/**
 * TurnQueue：每 Bot 一条独立队列，消息在**回合边界**才真正进回合。
 *
 * 语义（对应七条硬约束）：
 *   1. 每 Bot 一条队列（Map<botId, task[]>），无全局队列。
 *   2. 一次 pre-step 只认领一条任务。
 *   3. 单飞：同一 Bot 同一时刻只有一个 inflight 任务、一次投递尝试。
 *   4. 幂等：入队按 `messageId+botId` 查重；出队置 inflight；失败可重入队列。
 *   5. 查询：counts() 返回 pending / inflight / delivered / failed / orphan。
 *   6. 超时：inflight 后 60 秒仍未进回合 → failed，error="timeout"。
 *   7. 重启：残留的 queued / inflight 一律标 orphan 保留，绝不静默丢弃。
 *
 * 关键点：`delivered` 不是「调了 followup」，而是 `agent/pre-step` 确认这条消息
 * 真的进了回合。Bot 正在跑长任务时，新消息只能停在 queued。
 *
 * @module @local/hive-bot/host/turn-queue
 */

/** 队列任务状态。 */
export const TaskState = {
  QUEUED: 'queued',
  INFLIGHT: 'inflight',
  DELIVERED: 'delivered',
  SETTLED: 'settled',
  FAILED: 'failed',
  ORPHAN: 'orphan',
}

/** 未出队的超时阈值。 */
const DEQUEUE_TIMEOUT_MS = 60_000

/**
 * 每个 Bot 一条队列的投递调度器。
 */
export class TurnQueue {
  /**
   * @param {import('./bots.js').BotManager} bots
   * @param {import('./store.js').BotStore} store
   * @param {object} options
   * @param {number} [options.maxPerBot] - 单 Bot 待投上限，满了明确拒绝
   * @param {number} [options.maxAttempts] - 单条最大尝试次数
   * @param {ReturnType<import('@deepseek-ai/cordis').Context['logger']>} log
   */
  constructor(bots, store, options, log) {
    this.bots = bots
    this.store = store
    this.log = log
    this.maxPerBot = options?.maxPerBot ?? 50
    this.maxAttempts = options?.maxAttempts ?? 2
    /** @type {Map<string, object[]>} botId -> 该 Bot 的队列 */
    this.queues = new Map()
    /** @type {Set<string>} 单飞锁 */
    this.locked = new Set()
    /** @type {Map<string, NodeJS.Timeout>} taskId -> 超时计时器 */
    this.timers = new Map()
    this.restore()
  }

  state() {
    const state = this.store.state ?? this.store.load()
    state.queue ??= []
    return state
  }

  bucket(botId) {
    let list = this.queues.get(botId)
    if (list === undefined) { list = []; this.queues.set(botId, list) }
    return list
  }

  /** 7. 重启扫描：残留任务标 orphan 保留，不删。 */
  restore() {
    const state = this.state()
    let orphans = 0
    for (const task of state.queue) {
      if (task.state !== TaskState.QUEUED && task.state !== TaskState.INFLIGHT) continue
      task.state = TaskState.ORPHAN
      task.error = 'orphan: 宿主在投递完成前退出'
      task.orphanedAt = Date.now()
      orphans += 1
    }
    if (orphans > 0) this.log.warn('队列恢复：%d 条残留任务标记为 orphan（保留可查）', orphans)
    this.store.save(state)
  }

  /** 5. 计数查询。 */
  counts() {
    const state = this.state()
    const byBot = new Map()
    for (const task of state.queue) {
      const bot = this.bots.find(task.botId)
      const name = bot?.name ?? task.botId
      if (!byBot.has(name)) {
        byBot.set(name, { bot: name, pending: 0, inflight: 0, delivered: 0, failed: 0, orphan: 0, settled: 0 })
      }
      const row = byBot.get(name)
      if (task.state === TaskState.QUEUED) row.pending += 1
      else if (task.state === TaskState.INFLIGHT) row.inflight += 1
      else if (task.state === TaskState.DELIVERED) row.delivered += 1
      else if (task.state === TaskState.FAILED) row.failed += 1
      else if (task.state === TaskState.ORPHAN) row.orphan += 1
      else if (task.state === TaskState.SETTLED) row.settled += 1
    }
    return [...byBot.values()]
  }

  /** 4. 幂等键。 */
  keyOf(messageId, botId) {
    return `${messageId}:${botId}`
  }

  hasKey(messageId, botId) {
    return this.state().queue.some(task => task.key === this.keyOf(messageId, botId))
  }

  /**
   * 入队：先去重，再看队列余量；不立刻投递。
   * @param {object} bot
   * @param {{text:string, messageId?:string, traceId?:string, groupId?:string, hops?:number}} input
   */
  enqueue(bot, input) {
    const key = this.keyOf(input.messageId ?? `anon-${Date.now()}`, bot.id)
    if (this.hasKey(input.messageId, bot.id)) {
      this.log.info('幂等命中，跳过重复入队：%s', key)
      return { accepted: false, reason: 'duplicate', key }
    }
    const list = this.bucket(bot.id)
    const pending = list.filter(task => task.state === TaskState.QUEUED || task.state === TaskState.INFLIGHT).length
    if (pending >= this.maxPerBot) {
      this.log.warn('队列已满（%d），拒绝入队：%s', pending, bot.name)
      return { accepted: false, reason: `queue-full(${this.maxPerBot})`, key }
    }

    const task = {
      id: `task-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      key,
      botId: bot.id,
      text: input.text,
      traceId: input.traceId,
      messageId: input.messageId,
      groupId: input.groupId,
      hops: input.hops ?? 0,
      state: TaskState.QUEUED,
      attempts: 0,
      createdAt: Date.now(),
    }
    list.push(task)
    this.state().queue.push(task)
    this.store.save(this.state())
    void this.pump(bot)
    return { accepted: true, task, key }
  }

  /** 该 Bot 是否已有 inflight 任务（3. 单飞）。 */
  inflightOf(bot) {
    return this.bucket(bot.id).find(task => task.state === TaskState.INFLIGHT)
  }

  /** 该 Bot 是否正在跑回合。 */
  isBusy(bot) {
    return this.bots.statusOf(bot) === 'running'
  }

  /**
   * 尝试出队：只有「空闲 + 无 inflight」才发送唤醒。真正置 delivered 在 pre-step。
   * @param {object} bot
   */
  async pump(bot) {
    if (this.locked.has(bot.id)) return
    const list = this.bucket(bot.id)
    const task = list.find(item => item.state === TaskState.QUEUED)
    if (task === undefined) return

    // 3. 单飞：已有 inflight 就不发第二条
    if (this.inflightOf(bot) !== undefined) return
    // Bot 正在跑回合：原地等，消息留在 queued
    if (this.isBusy(bot)) {
      this.log.info('%s 正在跑回合，%d 条留队', bot.name, list.filter(t => t.state === TaskState.QUEUED).length)
      return
    }

    this.locked.add(bot.id)
    try {
      task.state = TaskState.INFLIGHT
      task.attempts += 1
      task.inflightAt = Date.now()
      this.armTimeout(task, bot)

      const result = await this.bots.deliver(bot, { text: task.text, traceId: task.traceId })
      if (!result.delivered) {
        this.clearTimeout(task.id)
        task.error = result.error
        task.state = task.attempts < this.maxAttempts ? TaskState.QUEUED : TaskState.FAILED
        this.log.warn('投递失败（第 %d 次）：%s', task.attempts, String(result.error))
      }
    } catch (error) {
      this.clearTimeout(task.id)
      task.error = String(error)
      task.state = task.attempts < this.maxAttempts ? TaskState.QUEUED : TaskState.FAILED
    } finally {
      this.locked.delete(bot.id)
      this.store.save(this.state())
    }
  }

  /** 6. 超时：inflight 后 60 秒仍未进回合 → failed。 */
  armTimeout(task, bot) {
    this.clearTimeout(task.id)
    const timer = setTimeout(() => {
      if (task.state !== TaskState.INFLIGHT) return
      task.state = TaskState.FAILED
      task.error = 'timeout'
      task.timedOutAt = Date.now()
      this.log.warn('出队超时 60s → failed：%s', bot.name)
      this.store.save(this.state())
      void this.pump(bot)
    }, DEQUEUE_TIMEOUT_MS)
    timer.unref?.()
    this.timers.set(task.id, timer)
  }

  clearTimeout(taskId) {
    const timer = this.timers.get(taskId)
    if (timer !== undefined) { clearTimeout(timer); this.timers.delete(taskId) }
  }

  /**
   * 2. pre-step 边界：一次只认领一条 inflight 任务，置 delivered。
   * @param {object} bot
   */
  onPreStep(bot) {
    const task = this.inflightOf(bot)
    if (task === undefined) return
    this.clearTimeout(task.id)
    task.state = TaskState.DELIVERED
    task.deliveredAt = Date.now()
    this.store.save(this.state())
    this.log.info('回合边界出队：%s（%s）', bot.name, task.key)
  }

  /**
   * 回合结束：delivered → settled，并继续出队下一条。
   * @param {object} bot
   */
  onStatus(bot, status) {
    if (status === 'running') return
    const list = this.bucket(bot.id)
    let changed = false
    for (const task of list) {
      if (task.state !== TaskState.DELIVERED) continue
      task.state = TaskState.SETTLED
      task.settledAt = Date.now()
      changed = true
    }
    if (changed) {
      this.queues.set(bot.id, list.filter(task => task.state !== TaskState.SETTLED))
      this.store.save(this.state())
    }
    void this.pump(bot)
  }

  /** 卸载：清计时器，不丢状态。 */
  dispose() {
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    this.store.save(this.state())
  }
}
