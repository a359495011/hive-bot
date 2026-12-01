/**
 * TurnQueue：每 Bot 一条独立队列，消息在**回合边界**才真正进回合。
 *
 * 语义（七条硬约束 + 刷屏规则）：
 *   1. 每 Bot 一条队列（Map<botId, task[]>），无全局队列。
 *   2. 一次 pre-step 只认领一条任务。
 *   3. 单飞：同一 Bot 同一时刻只有一个 inflight 任务。
 *   4. 幂等：按 `messageId+botId` 查重；失败可重入。
 *   5. 查询：counts() / orphans()。
 *   6. 超时：**入队即计时**，60 秒未出队 → failed，error="timeout"。
 *   7. 重启：残留 queued/inflight → orphan，保留可查。
 *
 * 刷屏规则：
 *   - 合并：同一 Bot 待投超过 mergeThreshold(3) 条时，最老的前 N 条合并成一条投递，
 *     保留 mergedFrom 里的原始 messageId 列表；合并后**只回一次**。
 *   - 节流：单 Bot 每 60 秒最多消费 throttlePerMinute(6) 条，超出原地留队（降级），
 *     时间戳落盘，重启不清零。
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
  MERGED: 'merged',
}

const SECOND = 1000
const SWEEP_MS = 5 * SECOND
const MINUTE = 60 * SECOND

/** 不可达（离线/会话起不来）的超时：短，因为等也没用。 */
const UNREACHABLE_MS = 60 * SECOND

/** 可达但没人消费（stalled）的超时：长，给队列和调度留余量。 */
const STALLED_MS = 600 * SECOND

/** 单条任务最多尝试几次，超过锁 discarded。 */
const MAX_ATTEMPTS = 4

/** 三档优先级：数字越小越先出队（对齐 DS Bot 的 foreground/interactive/background）。 */
export const PRIORITY_RANK = { foreground: 0, interactive: 1, background: 2 }

/** 老化步长：每等这么久，有效优先级提升一档（防饿死）。 */
const AGING_MS = 60 * SECOND

/** 每出队这么多次，强制服务一条 background（配额，防低档饿死）。 */
const QUOTA_EVERY = 3

/**
 * 每个 Bot 一条队列的投递调度器。
 */
export class TurnQueue {
  /**
   * @param {import('./bots.js').BotManager} bots
   * @param {import('./store.js').BotStore} store
   * @param {object} options
   * @param {number} [options.maxPerBot] - 单 Bot 待投上限
   * @param {number} [options.maxAttempts] - 单条最大尝试次数
   * @param {number} [options.mergeThreshold] - 积压超过几条开始合并
   * @param {number} [options.throttlePerMinute] - 单 Bot 每分钟最多消费几条
   * @param {number} [options.keepSettled] - state.queue 里保留多少条已完成记录
   * @param {ReturnType<import('@deepseek-ai/cordis').Context['logger']>} log
   */
  constructor(bots, store, options, log) {
    this.bots = bots
    this.store = store
    this.log = log
    this.maxPerBot = options?.maxPerBot ?? 50
    this.maxAttempts = MAX_ATTEMPTS
    this.mergeThreshold = options?.mergeThreshold ?? 3
    this.throttlePerMinute = options?.throttlePerMinute ?? 6

    this.keepSettled = options?.keepSettled ?? 100

    /** @type {Map<string, object[]>} botId -> 队列 */
    this.queues = new Map()
    /** @type {Set<string>} 单飞锁 */
    this.locked = new Set()
    /** @type {Map<string, number>} 最近一次成功出队时间 */
    this.lastDequeueAt = new Map()
    /** @type {Map<string, number>} 每个 Bot 累计出队次数（配额用） */
    this.dispatchCount = new Map()
    /** @type {Map<string, number>} 连续多少个 sweep 没有成功出队 */
    this.idleSweeps = new Map()
    /** @type {Set<string>} 故障注入：这些 Bot 的 pump 直接失效（仅测试用） */
    this.injectedFailure = new Set()

    this.restore()
    // 定时清扫：入队超时 + 继续出队（离线/被节流的队列不会被 pump 唤醒）
    this.sweeper = setInterval(() => this.sweep(), 5 * SECOND)
    this.sweeper.unref?.()
  }

  state() {
    const state = this.store.state ?? this.store.load()
    state.queue ??= []
    // orphan 独立存储：不进 queue、不受 prune 裁剪，重启多少次都留着
    state.orphans ??= []
    state.throttle ??= {}
    return state
  }

  bucket(botId) {
    let list = this.queues.get(botId)
    if (list === undefined) { list = []; this.queues.set(botId, list) }
    return list
  }

  /** 7. 重启扫描：queued / inflight → 移入独立的 orphans 池（不裁剪、不丢）。 */
  restore() {
    const state = this.state()
    // 历史兼容：旧版本把 orphan 原地留在 queue 里，这里一并搬进独立池
    const legacy = state.queue.filter(task => task.state === TaskState.ORPHAN)
    if (legacy.length > 0) {
      const ids = new Set(legacy.map(task => task.id))
      state.queue = state.queue.filter(task => !ids.has(task.id))
      state.orphans.push(...legacy)
      this.log.warn('迁移历史 orphan：%d 条移入独立池', legacy.length)
    }

    const leftovers = state.queue.filter(task => task.state === TaskState.QUEUED || task.state === TaskState.INFLIGHT)
    if (leftovers.length === 0) { this.store.save(state); return }
    const ids = new Set(leftovers.map(task => task.id))
    state.queue = state.queue.filter(task => !ids.has(task.id))
    for (const task of leftovers) {
      task.state = TaskState.ORPHAN
      task.error = 'orphan: 宿主在投递完成前退出'
      task.orphanedAt = Date.now()
      state.orphans.push(task)
    }
    this.log.warn('队列恢复：%d 条残留任务移入 orphan 池', leftovers.length)
    this.store.save(state)
  }

  /** 5. 计数。orphan 从独立池统计。 */
  counts() {
    const state = this.state()
    const rows = new Map()
    const touch = (botId) => {
      const name = this.bots.find(botId)?.name ?? botId
      if (!rows.has(name)) rows.set(name, { bot: name, pending: 0, inflight: 0, delivered: 0, failed: 0, orphan: 0, settled: 0, merged: 0, discarded: 0 })
      return rows.get(name)
    }
    for (const task of state.queue) {
      const row = touch(task.botId)
      if (task.state === TaskState.QUEUED) row.pending += 1
      else if (task.state === TaskState.INFLIGHT) row.inflight += 1
      else if (task.state === TaskState.DELIVERED) row.delivered += 1
      else if (task.state === TaskState.FAILED) row.failed += 1
      else if (task.state === TaskState.ORPHAN) row.orphan += 1
      else if (task.state === TaskState.SETTLED) row.settled += 1
      else if (task.state === TaskState.MERGED) row.merged += 1
      else if (task.state === TaskState.DISCARDED) row.discarded += 1
    }
    for (const task of state.orphans) {
      if (task.state === TaskState.DISCARDED) touch(task.botId).discarded += 1
      else touch(task.botId).orphan += 1
    }
    return [...rows.values()]
  }

  /** 7'. orphan 明细：支持游标分页，不到底不返回全部。 */
  orphans(page = {}) {
    const state = this.state()
    const limit = Math.min(Math.max(page.limit ?? 20, 1), 100)
    const offset = Number.isFinite(Number(page.cursor)) ? Number(page.cursor) : 0
    const alive = state.orphans.filter(task => task.state !== TaskState.DISCARDED)
    const slice = alive.slice(offset, offset + limit)
    return {
      items: slice.map(task => ({
        taskId: task.id,
        key: task.key,
        bot: this.bots.find(task.botId)?.name ?? task.botId,
        messageId: task.messageId,
        traceId: task.traceId,
        text: task.text,
        state: task.state,
        attempts: task.attempts,
        error: task.error,
        createdAt: task.createdAt,
        orphanedAt: task.orphanedAt,
      })),
      nextCursor: offset + limit < alive.length ? String(offset + limit) : undefined,
    }
  }

  /**
   * orphan → 回队列**队尾**。
   * - 目标不可达：直接抛 UNREACHABLE，不入队（别制造一条注定超时的任务）。
   * - 重试次数上限 4：第 4 次重试直接锁 discarded，不再回队。
   * - 不在这里投递：出队交正常调度（pump / 回合边界），否则绕过单飞与节流。
   */
  retry(taskId) {
    const state = this.state()
    const task = state.orphans.find(entry => entry.id === taskId || entry.key === taskId)
    if (task === undefined) throw new Error(`没有这条 orphan 任务：${taskId}`)
    const bot = this.bots.find(task.botId)
    if (bot === undefined) throw new Error(`任务对应的 Bot 已不存在：${task.botId}`)

    // 前置可达性校验
    if (this.bots.statusOf(bot) === 'offline') {
      const error = new Error(`目标 Bot 当前不可达（offline）：${bot.name}`)
      error.code = 'UNREACHABLE'
      throw error
    }

    task.retries = (task.retries ?? 0) + 1
    if (task.retries >= MAX_ATTEMPTS) {
      task.state = TaskState.DISCARDED
      task.discardedAt = Date.now()
      task.discardReason = 'retries-exhausted'
      this.store.save(state)
      this.log.warn('重试 %d 次仍失败 → discarded：%s', task.retries, bot.name)
      return { taskId: task.id, state: task.state }
    }

    state.orphans = state.orphans.filter(entry => entry !== task)
    task.state = TaskState.QUEUED
    task.attempts = 0
    task.createdAt = Date.now()
    task.lastProgressAt = Date.now()
    task.deadline = Date.now() + STALLED_MS
    delete task.error
    delete task.orphanedAt
    task.requeuedAt = Date.now()
    state.queue.push(task)
    this.bucket(bot.id).push(task)
    this.store.save(state)
    this.log.info('orphan 回队列队尾：%s -> %s（第 %d 次重试，等调度出队）', taskId, bot.name, task.retries)
    return { taskId: task.id, state: task.state }
  }

  /** orphan → 丢弃（保留审计痕迹，不再重投）。 */
  discard(taskId, reason) {
    const state = this.state()
    const task = state.orphans.find(entry => entry.id === taskId || entry.key === taskId)
    if (task === undefined) throw new Error(`没有这条 orphan 任务：${taskId}`)
    task.state = TaskState.DISCARDED
    task.discardedAt = Date.now()
    task.discardReason = reason ?? 'manual'
    this.store.save(state)
    this.log.info('orphan 已丢弃：%s（%s）', taskId, task.discardReason)
    return { taskId: task.id, state: task.state }
  }

  keyOf(messageId, botId) {
    return `${messageId}:${botId}`
  }

  /**
   * 有效优先级 = 基础档位 − 已等待档数（老化），**但封顶**：
   * background 最多升到 interactive（rank 1），永远到不了 foreground（rank 0）。
   * 想让低档任务被服务，靠配额（见 pickNext），不靠老化越级。
   */
  effectiveRank(task, now = Date.now()) {
    const base = PRIORITY_RANK[task.priority ?? 'interactive'] ?? 1
    const cap = base === 0 ? 0 : 1
    const aged = Math.floor((now - (task.enqueuedFor ?? task.createdAt)) / AGING_MS)
    return Math.max(cap, base - aged)
  }

  /**
   * 选下一个出队任务：
   *   1) 配额：每 QUOTA_EVERY 次出队，强制服务一条 background（防反向饿死／防低档饿死）
   *   2) 否则按 (有效优先级, 入队时间) —— 同档严格 FIFO
   */
  pickNext(list, botId, now = Date.now()) {
    const queued = list.filter(task => task.state === TaskState.QUEUED)
    if (queued.length === 0) return undefined

    const dispatched = this.dispatchCount.get(botId) ?? 0
    if (dispatched > 0 && dispatched % QUOTA_EVERY === 0) {
      const lowTier = queued
        .filter(task => (task.priority ?? 'interactive') === 'background')
        .sort((a, b) => a.createdAt - b.createdAt)[0]
      if (lowTier !== undefined) {
        this.log.info('配额出队：服务 background（第 %d 次出队）', dispatched + 1)
        return lowTier
      }
    }

    return queued.sort((a, b) => (this.effectiveRank(a, now) - this.effectiveRank(b, now))
      || (a.createdAt - b.createdAt))[0]
  }

  hasKey(messageId, botId) {
    return this.state().queue.some(task => task.key === this.keyOf(messageId, botId))
  }

  /** 节流：最近一分钟该 Bot 已消费几条（落盘）。 */
  consumedLastMinute(bot) {
    const state = this.state()
    const now = Date.now()
    const list = (state.throttle[bot.id] ?? []).filter(time => now - time < MINUTE)
    state.throttle[bot.id] = list
    return list.length
  }

  markConsumed(bot) {
    const state = this.state()
    const list = state.throttle[bot.id] ?? []
    list.push(Date.now())
    state.throttle[bot.id] = list
    this.store.save(state)
  }

  /**
   * 入队。超时从这里开始计时（6）。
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

    const now = Date.now()
    const task = {
      id: `task-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      key,
      botId: bot.id,
      text: input.text,
      traceId: input.traceId,
      messageId: input.messageId,
      groupId: input.groupId,
      hops: input.hops ?? 0,
      state: TaskState.QUEUED,
      priority: input.priority ?? 'interactive',
      attempts: 0,
      retries: 0,
      createdAt: now,
      lastProgressAt: now,
      deadline: now + STALLED_MS,
    }
    list.push(task)
    this.state().queue.push(task)
    this.store.save(this.state())
    void this.pump(bot)
    return { accepted: true, task, key }
  }

  inflightOf(bot) {
    return this.bucket(bot.id).find(task => task.state === TaskState.INFLIGHT)
  }

  isBusy(bot) {
    return this.bots.statusOf(bot) === 'running'
  }

  /**
   * 合并：积压超过阈值时，把最老的前 N 条合成一条，原始条目置 merged 并保留。
   * @param {object} bot
   * @returns {object|undefined} 合并出的新任务（已入队）
   */
  mergeIfBacklogged(bot) {
    const list = this.bucket(bot.id)
    // background 不参与合并：合并会把低档任务吞进高档批次，配额就测不出来了
    const queued = list.filter(task => task.state === TaskState.QUEUED && (task.priority ?? 'interactive') !== 'background')
    if (queued.length <= this.mergeThreshold) return undefined

    const group = queued.slice(0, this.mergeThreshold)
    const merged = {
      id: `task-${Date.now().toString(36)}-m${Math.random().toString(36).slice(2, 4)}`,
      key: `${group.map(task => task.key).join('|')}`,
      botId: bot.id,
      text: `[合并 ${group.length} 条] ` + group.map((task, index) => `(${index + 1}) ${task.text}`).join(' '),
      traceId: group[0].traceId,
      messageId: group.map(task => task.messageId).filter(Boolean).join(','),
      mergedFrom: group.map(task => ({ id: task.id, messageId: task.messageId, text: task.text })),
      state: TaskState.QUEUED,
      attempts: 0,
      createdAt: Date.now(),
      deadline: Date.now() + STALLED_MS,
    }
    for (const task of group) {
      task.state = TaskState.MERGED
      task.mergedInto = merged.id
    }
    list.unshift(merged)
    this.state().queue.push(merged)
    this.store.save(this.state())
    this.log.info('积压 %d 条，合并前 %d 条为一条：%s', queued.length, group.length, bot.name)
    return merged
  }

  /**
   * 出队并投递。单飞 + 节流 + 合并都在这里。
   * @param {object} bot
   */
  async pump(bot) {
    if (this.injectedFailure.has(bot.id)) return
    if (this.locked.has(bot.id)) return

    // 合并先于出队：一次说太多不如一次说清楚
    if (this.bucket(bot.id).filter(task => task.state === TaskState.QUEUED).length > this.mergeThreshold) {
      this.mergeIfBacklogged(bot)
    }

    // 出队顺序：配额优先服务 background，否则按 (有效优先级, 入队时间)
    const list = this.bucket(bot.id)
    const task = this.pickNext(list, bot.id)
    if (task === undefined) return

    if (this.inflightOf(bot) !== undefined) return

    // 离线 Bot：消息留队，等上线或超时（超时由 sweep 按 unreachable 处理）
    if (this.bots.statusOf(bot) === 'offline') {
      this.log.info('%s 离线，%d 条留队', bot.name, list.filter(t => t.state === TaskState.QUEUED).length)
      return
    }

    if (this.isBusy(bot)) {
      this.log.info('%s 正在跑回合，留队等边界', bot.name)
      return
    }

    // 节流：超了就下一轮再试；队列还活着，算进展，不参与超时计时
    if (this.consumedLastMinute(bot) >= this.throttlePerMinute) {
      return
    }

    this.locked.add(bot.id)
    try {
      task.state = TaskState.INFLIGHT
      task.attempts += 1
      task.inflightAt = Date.now()
      this.markConsumed(bot)
      this.dispatchCount.set(bot.id, (this.dispatchCount.get(bot.id) ?? 0) + 1)
      this.onDequeued(bot.id)

      const result = await this.bots.deliver(bot, { text: task.text, traceId: task.traceId })
      if (!result.delivered) {
        task.error = result.error
        if (task.attempts >= MAX_ATTEMPTS) {
          task.state = TaskState.DISCARDED
          task.discardedAt = Date.now()
          task.discardReason = 'attempts-exhausted'
          this.log.warn('尝试 %d 次仍失败 → discarded：%s', task.attempts, bot.name)
        } else {
          task.state = TaskState.QUEUED
          this.log.warn('投递失败（第 %d 次）：%s', task.attempts, String(result.error))
        }
        if (task.state === TaskState.DISCARDED) this.splitBack(task, bot)
      }
    } catch (error) {
      task.error = String(error)
      task.state = task.attempts >= MAX_ATTEMPTS ? TaskState.DISCARDED : TaskState.QUEUED
    } finally {
      this.locked.delete(bot.id)
      this.store.save(this.state())
    }
  }

  /** 6. 清扫：进展制超时 + stalled 门控 + 故障注入。 */
  sweep() {
    const now = Date.now()
    let changed = false
    for (const [botId, list] of this.queues) {
      const bot = this.bots.find(botId)
      if (bot === undefined) continue
      const offline = this.bots.statusOf(bot) === 'offline'
      const busy = this.isBusy(bot)
      const throttled = this.consumedLastMinute(bot) >= this.throttlePerMinute
      const recentDequeue = now - (this.lastDequeueAt.get(botId) ?? 0) < 3 * SWEEP_MS

      // stalled 门控三条件：不忙 + 不在节流冷却 + 连续 N 个 sweep 无成功出队
      const sweeps = recentDequeue ? 0 : (this.idleSweeps.get(botId) ?? 0) + 1
      this.idleSweeps.set(botId, sweeps)
      const gateOpen = !busy && !throttled && sweeps >= 3

      for (const task of list) {
        const lastProgress = task.lastProgressAt ?? task.inflightAt ?? task.createdAt

        if (task.state === TaskState.INFLIGHT) {
          // 发出后目标离线 → unreachable；否则按无进展算 stalled
          if (offline) {
            if (now - lastProgress < UNREACHABLE_MS) continue
            task.state = TaskState.FAILED
            task.error = 'unreachable'
            task.timedOutAt = now
            changed = true
            this.log.warn('已发出且目标离线 %ds → failed:unreachable（%s）', Math.round(UNREACHABLE_MS / 1000), botId)
            continue
          }
          if (!gateOpen || now - lastProgress < STALLED_MS) continue
          task.state = TaskState.FAILED
          task.error = 'stalled'
          task.timedOutAt = now
          changed = true
          this.log.warn('已发出 %ds 无进展 → failed:stalled（%s）', Math.round(STALLED_MS / 1000), botId)
          continue
        }
        if (task.state !== TaskState.QUEUED) continue

        // 不可达：从入队算 60 秒
        if (offline) {
          if (now - task.createdAt < UNREACHABLE_MS) continue
          task.state = TaskState.FAILED
          task.error = 'unreachable'
          task.timedOutAt = now
          changed = true
          this.log.warn('离线 %ds 未投 → failed:unreachable（%s）', Math.round(UNREACHABLE_MS / 1000), botId)
          if (this.splitBack(task, bot) > 0) changed = true
          continue
        }

        // 可达：门控打开 + 600 秒无进展 才判 stalled
        if (!gateOpen || now - lastProgress < STALLED_MS) continue
        task.state = TaskState.FAILED
        task.error = 'stalled'
        task.timedOutAt = now
        changed = true
        this.log.warn('%ds 无进展 → failed:stalled（%s）', Math.round(STALLED_MS / 1000), botId)
        if (this.splitBack(task, bot) > 0) changed = true
      }
      void this.pump(bot)
    }
    if (changed) this.store.save(this.state())
    this.prune()
  }

  /**
   * 队列真的前移时才刷新进展：本条出队，或前面那条投递成功把队伍推进一步。
   * 「Bot 忙」「pump 跑了一次」都不算进展——那是等待，不是推进。
   */
  onDequeued(botId, now = Date.now()) {
    this.lastDequeueAt.set(botId, now)
    this.idleSweeps.set(botId, 0)
    for (const task of this.bucket(botId)) {
      if (task.state === TaskState.QUEUED || task.state === TaskState.INFLIGHT) task.lastProgressAt = now
    }
  }

  /** 测试用：让某个 Bot 的 pump 失效，用来验证 stalled 真的会触发。 */
  injectPumpFailure(botId, fail) {
    if (fail) this.injectedFailure.add(botId)
    else this.injectedFailure.delete(botId)
  }

  /** 1. 保留上限：state.queue 里只留最近 keepSettled 条已完成记录。 */
  prune() {
    const state = this.state()
    const finished = [TaskState.SETTLED, TaskState.MERGED, TaskState.FAILED]
    const done = state.queue.filter(task => finished.includes(task.state))
    if (done.length <= this.keepSettled) return
    const drop = new Set(done.slice(0, done.length - this.keepSettled).map(task => task.id))
    state.queue = state.queue.filter(task => !drop.has(task.id))
    this.store.save(state)
  }

  /**
   * 合并任务失败/超时时，把 mergedFrom 里的原始消息拆回队首。
   * 否则合并会把 3 条消息「锁死」在 merged 状态：数据还在，但没有出路。
   * @param {object} task - 失败的合并任务
   * @param {object} bot
   * @returns {number} 拆回几条
   */
  splitBack(task, bot) {
    if (!Array.isArray(task.mergedFrom) || task.mergedFrom.length === 0) return 0
    const state = this.state()
    const list = this.bucket(bot.id)
    let restored = 0
    for (const origin of task.mergedFrom) {
      const original = state.queue.find(entry => entry.id === origin.id)
      if (original === undefined || original.state !== TaskState.MERGED) continue
      original.state = TaskState.QUEUED
      original.splitBack = true
      original.attempts = 0
      original.createdAt = Date.now()
      original.deadline = Date.now() + STALLED_MS
      delete original.mergedInto
      delete original.error
      if (!list.includes(original)) list.push(original)
      restored += 1
    }
    if (restored > 0) this.log.warn('合并任务失败，拆回 %d 条原始消息重投（%s）', restored, bot.name)
    return restored
  }

  /** 2. pre-step 边界：一次只认领一条 inflight。 */
  onPreStep(bot) {
    const task = this.inflightOf(bot)
    if (task === undefined) return
    task.state = TaskState.DELIVERED
    task.deliveredAt = Date.now()
    this.store.save(this.state())
    this.log.info('回合边界出队：%s（%s）', bot.name, task.key)
  }

  /** 回合结束：delivered → settled，继续出队。 */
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

  dispose() {
    if (this.sweeper !== undefined) clearInterval(this.sweeper)
    this.store.save(this.state())
  }
}
