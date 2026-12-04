import { classifyFailure } from './failure.js'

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
  CANCELLED: 'cancelled',
}

const SECOND = 1000
const SWEEP_MS = 5 * SECOND
const MINUTE = 60 * SECOND

/** 不可达（离线/会话起不来）的超时：短，因为等也没用。 */
const UNREACHABLE_MS = 60 * SECOND

/** 可达但没人消费（stalled）的超时：长，给队列和调度留余量。 */
const STALLED_MS = 600 * SECOND

/** 重试退避：第 n 次失败后等 backoffBase * 2^(n-1)，封顶 30s。 */
const BACKOFF_BASE_MS = 1 * SECOND
const BACKOFF_CAP_MS = 30 * SECOND

/** 单条任务最多尝试几次，超过锁 discarded。 */
const MAX_ATTEMPTS = 4

/** 三档优先级：数字越小越先出队（对齐 DS Bot 的 foreground/interactive/background）。 */
export const PRIORITY_RANK = { foreground: 0, interactive: 1, background: 2 }

/** 老化步长：每等这么久，有效优先级提升一档（防饿死）。 */
const AGING_MS = 15 * SECOND

/** 每出队这么多次，强制服务一条 background（配额，防低档饿死）。 */
const QUOTA_EVERY = 2   // 默认值；实际用 options.quotaEvery 覆盖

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
    this.stalledMs = options?.stalledMs ?? STALLED_MS
    this.unreachableMs = options?.unreachableMs ?? UNREACHABLE_MS
    this.agingMs = options?.agingMs ?? AGING_MS
    this.quotaEvery = options?.quotaEvery ?? QUOTA_EVERY
    /** 认领方身份：认领凭据要能分清「本机」与「别人」，双宿主时靠它判活认领。 */
    this.hostId = options?.hostId ?? 'host-local'
    /** 认领租约：超过这个时长没结算，别人可接管（防持有者崩溃把任务永久锁死）。 */
    this.claimLeaseMs = options?.claimLeaseMs ?? 10 * MINUTE
    /** 群回复回填钩子：({task, reply}) => void；不注册就只走原有投递语义。 */
    this.onGroupReply = typeof options?.onGroupReply === 'function' ? options.onGroupReply : undefined
    /** true 时低档老化可越过 foreground（会破坏「FG 必须最先」的验收口径） */
    this.allowPriorityInversion = options?.allowPriorityInversion === true

    /** @type {Map<string, object[]>} botId -> 队列 */
    this.queues = new Map()
    /** @type {Set<string>} 单飞锁 */
    this.locked = new Set()
    /** @type {Map<string, number>} 最近一次成功出队时间 */
    this.lastDequeueAt = new Map()
    /**
     * 全局出队计数（配额用）。
     * 初值 1 而不是 0：若从 0 开始，第一次出队就命中  % 3 === 0，
     * 会强制服务非 foreground，与「⑥ foreground 必须先出队」直接冲突。
     * 置 1 后配额在累计第 3 次出队生效，两条要求才同时成立。
     */
    this.dequeueCount = 1
    /** @type {Map<string, number>} 连续多少个 sweep 没有成功出队 */
    this.idleSweeps = new Map()
    /** @type {Set<string>} 故障注入：这些 Bot 的 pump 直接失效（仅测试用） */
    this.injectedFailure = new Set()
    /** @type {Map<string, (r:object)=>void>} taskId -> 等待者（send 用它等结果） */
    this.waiters = new Map()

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
    // 终态流水单独一张表：队列只放活任务，历史只增不裁（对齐 DS Bot 的 works/ready 分离）
    state.history ??= []
    state.throttle ??= {}
    return state
  }

  bucket(botId) {
    let list = this.queues.get(botId)
    if (list === undefined) { list = []; this.queues.set(botId, list) }
    return list
  }

  /**
   * 状态迁移：revision 单调 + 终态不可改写。
   * 返回 true=已迁移；false=重复结算被拒（记录告警，不抛错）。
   */
  transition(task, next) {
    const TERMINAL = new Set([
      TaskState.SETTLED, TaskState.FAILED, TaskState.DISCARDED,
      TaskState.MERGED, TaskState.CANCELLED,
    ])
    if (TERMINAL.has(task.state) && task.state !== next) {
      this.log.warn('拒绝重复结算：%s %s → %s', task.workId ?? task.id, task.state, next)
      return false
    }
    task.state = next
    task.revision = (task.revision ?? 1) + 1
    task.updatedAt = Date.now()
    // 失败一律在这里分类：调用方只写 error，分类与后续动作由这里定。
    if (next === TaskState.FAILED) {
      const verdict = classifyFailure({ message: String(task.error ?? task.reason ?? '') })
      task.failureKind = verdict.kind
      task.retryable = verdict.retryable
      task.needsHuman = verdict.needsHuman
    }
    return true
  }

  /**
   * 护栏 5：带凭据与版本认领（乐观锁）。
   *
   * - 同一任务同一时刻只允许一个**活**认领：别的持有者租约未过期就拒绝（already-claimed）；
   * - `expectedRevision` 与当前 revision 不符 → 放弃认领（revision-mismatch），
   *   说明读到的这条已经被别人改过，不能按旧快照动手；
   * - 成功写 `claimToken / claimedRevision / claimOwner / claimedAt / claimState=active`，
   *   并**立即落盘**：第二个宿主读到的就是已认领，而不是凭内存碰运气。
   *
   * 注意 `claimedRevision` 记的是认领**前**的版本；随后的状态迁移会把 revision 再 +1。
   *
   * @param {object} task
   * @param {{token?:string, owner?:string, expectedRevision?:number}} [options]
   * @returns {{ok:true, token:string}|{ok:false, reason:string}}
   */
  claim(task, options = {}) {
    if (task === undefined) return { ok: false, reason: 'no-task' }
    const owner = options.owner ?? this.hostId
    const expected = options.expectedRevision
    if (expected !== undefined && task.revision !== expected) {
      this.log.warn('放弃认领：%s 版本不符（期望 %d，实际 %d）', task.workId ?? task.id, expected, task.revision)
      return { ok: false, reason: 'revision-mismatch' }
    }
    if (task.claimState === 'active' && task.claimOwner !== owner) {
      const age = Date.now() - (task.claimedAt ?? 0)
      if (age < this.claimLeaseMs) {
        this.log.warn(
          '放弃认领：%s 已被 %s 持有（租约剩 %ds）',
          task.workId ?? task.id,
          task.claimOwner ?? 'unknown',
          Math.ceil((this.claimLeaseMs - age) / 1000),
        )
        return { ok: false, reason: 'already-claimed' }
      }
      this.log.warn('认领租约过期，接管：%s（原持有者 %s）', task.workId ?? task.id, task.claimOwner ?? 'unknown')
    }
    const token = options.token
      ?? `claim-${owner}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`
    task.claimToken = token
    task.claimedRevision = task.revision ?? 1
    task.claimOwner = owner
    task.claimedAt = Date.now()
    task.claimState = 'active'
    this.store.save(this.state())
    return { ok: true, token }
  }

  /**
   * 释放认领：任务结算/失败/重排时把凭据置为已结束。
   * 保留 token 与 claimedRevision 供反查，只改 `claimState`，不清痕迹。
   * @param {object} task
   * @param {string} [state] - settled / failed / discarded / released / cancelled / orphan / stale
   * @returns {boolean} 是否真的释放了一条活认领
   */
  releaseClaim(task, state = 'released') {
    if (task === undefined || task.claimState !== 'active') return false
    task.claimState = state
    task.claimReleasedAt = Date.now()
    return true
  }

  /** 7. 重启扫描：queued / inflight → 移入独立的 orphans 池（不裁剪、不丢）。 */
  restore() {
    const state = this.state()
    // workId 回填：旧任务没有就按原 id/key 派生一个稳定 id，保证重启后仍可对账。
    for (const task of [...state.queue, ...state.history, ...state.orphans]) {
      if (task.workId !== undefined) continue
      const seed = String(task.id ?? task.key ?? Math.random().toString(36).slice(2)).replace(/[^a-zA-Z0-9]/g, '')
      task.workId = `work-${seed.slice(-8) || Math.random().toString(36).slice(2, 10)}`
    }
    // 历史兼容：旧版本把 orphan 原地留在 queue 里，这里一并搬进独立池
    const legacy = state.queue.filter(task => task.state === TaskState.ORPHAN)
    if (legacy.length > 0) {
      const ids = new Set(legacy.map(task => task.id))
      state.queue = state.queue.filter(task => !ids.has(task.id))
      state.orphans.push(...legacy)
      this.log.warn('迁移历史 orphan：%d 条移入独立池', legacy.length)
    }

    // delivered 也必须算残留：宿主在回合中途被杀时，任务正处于 delivered，
    // 若不清掉，重启后 Bot 会话恢复发出的 turn/end 会把它错标成 settled（谎报完成）。
    const leftovers = state.queue.filter(task =>
      task.state === TaskState.QUEUED
      || task.state === TaskState.INFLIGHT
      || task.state === TaskState.DELIVERED)
    if (leftovers.length === 0) { this.store.save(state); return }
    const ids = new Set(leftovers.map(task => task.id))
    state.queue = state.queue.filter(task => !ids.has(task.id))
    // 单前台不变量：同一 Bot 不应同时有多条活跃 work；多出来的标 duplicateActive 供排查。
    const activeByBot = new Map()
    for (const task of leftovers) {
      const seen = activeByBot.get(task.botId) ?? 0
      activeByBot.set(task.botId, seen + 1)
      task.state = TaskState.ORPHAN
      task.needsVerification = true   // 重启残留：状态未知，先标待核实，不谎报完成
      if (seen > 0) {
        task.duplicateActive = true
        this.log.warn('同一 Bot 多条活跃 work：%s（%s）', task.botId, task.id)
      }
      // 护栏 5：宿主机重启后原认领已经没有执行者，标 stale 但保留凭据供反查。
      if (task.claimState === 'active') task.claimState = 'stale'
      task.error = 'orphan: 宿主在投递完成前退出'
      task.orphanedAt = Date.now()
      state.orphans.push(task)
    }
    this.log.warn('队列恢复：%d 条残留任务移入 orphan 池', leftovers.length)
    // 启动 GC：orphan 池只保留最近 200 条，避免长期堆积无限增长
    const ORPHAN_KEEP = 200
    if (state.orphans.length > ORPHAN_KEEP) {
      const dropped = state.orphans.length - ORPHAN_KEEP
      state.orphans = state.orphans.slice(-ORPHAN_KEEP)
      this.log.warn('orphan 池超上限，GC 裁掉最早 %d 条（保留最近 %d）', dropped, ORPHAN_KEEP)
    }
    this.store.save(state)
  }

  /**
   * 护栏 7：重启重放。对未消费的群投递补投一次（每条 work 只补一次）。
   * 由 index.js 在 groups 就绪后调用；不传回调就是空操作。
   */
  replayOrphans({ unconsumedFor, findBot } = {}) {
    if (typeof unconsumedFor !== 'function') return 0
    const state = this.state()
    let replayed = 0
    for (const task of state.orphans) {
      if (task.replayed === true) continue
      if (task.groupId === undefined || task.workId === undefined || typeof task.lastConsumedSeq !== 'number') continue
      const pending = unconsumedFor({
        workId: task.workId, groupId: task.groupId, lastConsumedSeq: task.lastConsumedSeq,
      })
      if (!Array.isArray(pending) || pending.length === 0) continue
      const bot = typeof findBot === 'function' ? findBot(task.targetBotId) : undefined
      if (bot === undefined) continue
      const text = pending.map(item => item.text).filter(Boolean).join('\n\n')
      if (text === '') continue
      const result = this.enqueue(bot, {
        text,
        messageId: `replay-${task.workId}`,
        groupId: task.groupId,
        priority: task.priority ?? 'interactive',
        bypass: true,
      })
      task.replayed = true
      if (result.accepted) replayed += 1
    }
    if (replayed > 0) this.store.save(state)
    return replayed
  }

  /** 5. 计数。orphan 从独立池统计。 */
  counts() {
    const state = this.state()
    const rows = new Map()
    const touch = (botId) => {
      const name = this.bots.find(botId)?.name ?? botId
      if (!rows.has(name)) rows.set(name, { bot: name, pending: 0, inflight: 0, delivered: 0, failed: 0, orphan: 0, settled: 0, merged: 0, discarded: 0, cancelled: 0 })
      return rows.get(name)
    }
    for (const task of [...state.queue, ...state.history]) {
      const row = touch(task.botId)
      if (task.state === TaskState.QUEUED) row.pending += 1
      else if (task.state === TaskState.INFLIGHT) row.inflight += 1
      else if (task.state === TaskState.DELIVERED) row.delivered += 1
      else if (task.state === TaskState.FAILED) row.failed += 1
      else if (task.state === TaskState.ORPHAN) row.orphan += 1
      else if (task.state === TaskState.SETTLED) row.settled += 1
      else if (task.state === TaskState.MERGED) row.merged += 1
      else if (task.state === TaskState.DISCARDED) row.discarded += 1
      else if (task.state === TaskState.CANCELLED) row.cancelled += 1
    }
    for (const task of state.orphans) {
      if (task.state === TaskState.DISCARDED) touch(task.botId).discarded += 1
      else touch(task.botId).orphan += 1
    }
    return [...rows.values()]
  }

  /**
   * 取消一条任务。
   * - queued：立即移出队列，状态置 cancelled，不再执行；
   * - inflight（已发给 Bot）：V1 不做抢占，只记录取消意图，等它这一轮跑完自然收尾。
   * @param {string} taskId
   * @param {string} [reason]
   */
  cancel(taskId, reason) {
    const state = this.state()
    const live = state.queue.find(task => task.id === taskId || task.key === taskId || task.workId === taskId)
    if (live === undefined) {
      const gone = [...state.orphans, ...state.history].find(task => task.id === taskId || task.key === taskId || task.workId === taskId)
      if (gone === undefined) throw new Error(`没有这条任务：${taskId}`)
      throw new Error(`任务已是终态（${gone.state}），不能取消`)
    }
    if (live.state === TaskState.CANCELLED) return { taskId: live.id, state: live.state, was: 'cancelled' }

    if (live.state === TaskState.INFLIGHT) {
      live.cancelRequestedAt = Date.now()
      live.cancelReason = reason ?? 'manual'
      this.store.save(state)
      this.log.warn('已记录取消意图（不抢占运行中回合）：%s', taskId)
      return { taskId: live.id, state: live.state, was: 'cooperative' }
    }

    const was = live.state
    live.state = TaskState.CANCELLED
    this.releaseClaim(live, 'cancelled')
    live.revision = (live.revision ?? 1) + 1
    live.updatedAt = Date.now()
    live.cancelledAt = Date.now()
    live.cancelReason = reason ?? 'manual'
    this.settleWaiter(live, 'cancelled')
    this.queues.set(live.botId, this.bucket(live.botId).filter(task => task.id !== live.id))
    this.store.save(state)
    this.log.info('任务已取消：%s（原状态 %s）', taskId, was)
    return { taskId: live.id, state: live.state, was }
  }

  /**
   * 死信列表：discarded / failed 的任务，带原因与重试次数（可翻页）。
   * 这就是「死信队列」的查询入口——没有它，死信只是内存里的一个状态值。
   */
  deadLetters(page = {}) {
    const state = this.state()
    const limit = Math.min(Math.max(page.limit ?? 20, 1), 100)
    const offset = Number.isFinite(Number(page.cursor)) ? Number(page.cursor) : 0
    const all = [...state.queue, ...state.history, ...state.orphans]
      .filter(task => task.state === TaskState.DISCARDED || task.state === TaskState.FAILED)
    const slice = all.slice(offset, offset + limit)
    return {
      items: slice.map(task => ({
        taskId: task.id,
        bot: this.bots.find(task.botId)?.name ?? task.botId,
        state: task.state,
        error: task.error,
        attempts: task.attempts,
        retries: task.retries ?? 0,
        messageId: task.messageId,
        traceId: task.traceId,
        text: (task.text ?? '').slice(0, 120),
        firstSeen: task.createdAt,
        lastSeen: task.timedOutAt ?? task.discardedAt ?? task.settledAt ?? task.createdAt,
      })),
      nextCursor: offset + limit < all.length ? String(offset + limit) : undefined,
      total: all.length,
    }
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

    // 先计次再校验可达性：反复重试到放弃是运维兜底语义。
    // 若先抛 UNREACHABLE，retries 永远到不了上限，discarded 就成了死代码。
    task.retries = (task.retries ?? 0) + 1
    if (task.retries >= MAX_ATTEMPTS) {
      task.state = TaskState.DISCARDED
      task.discardedAt = Date.now()
      task.discardReason = 'retries-exhausted'
      task.error = 'retries-exhausted'
      this.store.save(state)
      this.log.warn('重试 %d 次仍失败 → discarded：%s', task.retries, bot.name)
      return { taskId: task.id, state: task.state }
    }

    // 未到上限才做前置可达性校验（先落盘，避免重启丢计数）
    this.store.save(state)
    if (this.bots.statusOf(bot) === 'offline') {
      const error = new Error(`目标 Bot 当前不可达（offline）：${bot.name}`)
      error.code = 'UNREACHABLE'
      throw error
    }

    state.orphans = state.orphans.filter(entry => entry !== task)
    task.state = TaskState.QUEUED
    task.attempts = 0
    task.createdAt = Date.now()
    task.lastProgressAt = Date.now()
    task.deadline = Date.now() + this.stalledMs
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
   * 有效优先级（规格）：
   *   base      = 0/1/2
   *   aged      = floor((now - createdAt) / 60s)      // 每等 60 秒提升一档
   *   floorRank = max(0, base - aged)
   *   ceilRank  = min(base, 1)                        // 封顶：最高只到 interactive
   *   return max(floorRank, ceilRank)
   * 即：foreground 恒为 0；interactive 恒为 1；background 从 2 老化到 1 为止，永不越级到 0。
   */
  effectiveRank(task, now = Date.now()) {
    const base = PRIORITY_RANK[task.priority ?? 'interactive'] ?? 1
    const aged = Math.floor((now - (task.createdAt ?? now)) / this.agingMs)
    const floorRank = Math.max(0, base - aged)
    // 默认封顶到 interactive：低档可以变强，但永不越过 foreground。
    // allowPriorityInversion=true 时才放开到 0（会破坏「FG 必须最先出队」的验收口径）。
    const ceilRank = this.allowPriorityInversion ? 0 : Math.min(base, 1)
    return Math.max(floorRank, ceilRank)
  }

  /**
   * 选下一个出队任务（规格）：
   *   全局 dequeueCount，每成功出队 +1；
   *   count % 3 === 0 且存在非 foreground 待出 → 强制选非 foreground 中 (effectiveRank, enqueuedAt) 最小者；
   *   否则按 (effectiveRank, enqueuedAt, seq) 取首；
   *   非 foreground 为空时照常出前台，不空转。
   */
  pickNext(list, now = Date.now()) {
    const queued = list.filter(task => task.state === TaskState.QUEUED)
    if (queued.length === 0) return undefined

    const byRank = (a, b) => (this.effectiveRank(a, now) - this.effectiveRank(b, now))
      || ((a.enqueuedAt ?? a.createdAt) - (b.enqueuedAt ?? b.createdAt))
      || ((a.seq ?? 0) - (b.seq ?? 0))

    const ready = queued.filter(task => (task.nextAttemptAt ?? 0) <= now)
    if (ready.length === 0) return undefined
    const pool = ready

    if (this.dequeueCount % this.quotaEvery === 0) {
      const lowTier = pool
        .filter(task => (task.priority ?? 'interactive') !== 'foreground')
        .sort(byRank)[0]
      if (lowTier !== undefined) {
        this.log.info('配额出队：第 %d 次，服务 %s', this.dequeueCount + 1, lowTier.priority ?? 'interactive')
        return lowTier
      }
    }

    return pool.sort(byRank)[0]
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
    // 空任务不入队：空白消息送到模型只会换回一句空话，白烧一次调用。
    // 统一返回结构化原因，调用方（面板/工作流/测试）不用靠异常判断。
    const text = typeof input?.text === 'string' ? input.text.trim() : ''
    if (text === '') {
      this.log.warn('拒绝空任务入队：%s（empty-text）', bot.name)
      return { accepted: false, reason: 'empty-text', code: 'E_EMPTY_TEXT', key }
    }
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
      // workId：一件事的稳定身份；id/key 保留兼容旧调用。
      workId: input.workId ?? `work-${now.toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      kind: input.kind ?? 'foreground',
      revision: 1,
      key,
      botId: bot.id,
      text,
      traceId: input.traceId,
      messageId: input.messageId,
      groupId: input.groupId,
      hops: input.hops ?? 0,
      state: TaskState.QUEUED,
      priority: input.priority ?? 'interactive',
      bypass: input.bypass === true,
      seq: (this.seqCounter = (this.seqCounter ?? 0) + 1),
      enqueuedAt: now,
      attempts: 0,
      retries: 0,
      createdAt: now,
      lastProgressAt: now,
      deadline: now + this.stalledMs,
      // 工作流节点不允许被合并：合并会让节点失去自己的 task key，永远等不到终态。
      ...input.noMerge === true ? { noMerge: true } : {},
      ...input.workflowRunId === undefined ? {} : { workflowRunId: input.workflowRunId },
      ...input.workflowNodeId === undefined ? {} : { workflowNodeId: input.workflowNodeId },
    }
    // 根 work 与回信地址：没有就取自己/默认人，保证每条 work 都能被对账。
    task.rootWorkId = input.rootWorkId ?? task.workId
    task.parentWorkId = input.parentWorkId
    task.returnAddress = input.returnAddress ?? (task.kind === 'group' && input.groupId !== undefined ? `room:${input.groupId}` : 'human')
    list.push(task)
    this.state().queue.push(task)
    this.store.save(this.state())
    void this.pump(bot)
    return { accepted: true, task, key }
  }

  inflightOf(bot) {
    return this.bucket(bot.id).find(task => task.state === TaskState.INFLIGHT)
  }

  /**
   * 回合结束记一次进展签名：
   * 同一签名连续出现 → stagnationCount+1；变了就清零。
   * 连续 3 次相同即标 stagnation（告警，不自动中止）。
   */
  noteProgress(bot, signature) {
    const task = this.inflightOf(bot)
    if (task === undefined) return undefined
    if (task.progressSignature === signature) {
      task.stagnationCount = (task.stagnationCount ?? 0) + 1
    } else {
      task.progressSignature = signature
      task.stagnationCount = 0
      task.stagnation = false
    }
    task.lastProgressAt = Date.now()
    if (task.stagnationCount >= 3) {
      task.stagnation = true
      this.log.warn('进展停滞：%s（同一签名连续 %d 次）', bot.name, task.stagnationCount)
    }
    this.store.save(this.state())
    return task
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
    // 只合并同一档位的任务：
    //  - background 不参与（会被吞进高档批次，配额测不出来）
    //  - 不同档混批会让合并后的任务丢掉真正的优先级
    const byTier = new Map()
    for (const task of list) {
      if (task.state !== TaskState.QUEUED) continue
      const tier = task.priority ?? 'interactive'
      if (tier === 'background') continue
      // 工作流节点不参与合并：合并后节点的 key 会消失，运行器永远等不到终态。
      if (task.noMerge === true) continue
      if (!byTier.has(tier)) byTier.set(tier, [])
      byTier.get(tier).push(task)
    }
    let tier
    let queued
    for (const [name, group] of byTier) {
      if (group.length > this.mergeThreshold && (queued === undefined || group.length > queued.length)) {
        tier = name
        queued = group
      }
    }
    if (queued === undefined) return undefined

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
      priority: tier,
      attempts: 0,
      createdAt: Date.now(),
      deadline: Date.now() + this.stalledMs,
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
   * 认领下一个任务：选中 + 迁到 inflight 一步完成。
   * 对应 DS Bot 的 `claimReady`（DELETE 成功即认领）——语义上「认领即状态迁移」，
   * 认领方是唯一有权投递它的人。认证由 `claim()` 负责（凭据 + 版本），
   * 认领失败就不动这条任务，等下一次边界。
   * @param {object} bot
   * @param {{token?:string, owner?:string, expectedRevision?:number}} [options]
   * @returns {object|undefined}
   */
  claimNext(bot, options = {}) {
    const bypassCandidate = this.bucket(bot.id).find(task => task.state === TaskState.QUEUED && task.bypass === true)
    if (bypassCandidate === undefined && this.inflightOf(bot) !== undefined) return undefined
    const task = this.pickNext(this.bucket(bot.id))
    if (task === undefined) return undefined
    if ((task.nextAttemptAt ?? 0) > Date.now()) return undefined

    const claimed = this.claim(task, options)
    if (!claimed.ok) return undefined
    this.transition(task, TaskState.INFLIGHT)
    task.attempts += 1
    task.inflightAt = Date.now()
    task.lastProgressAt = task.inflightAt
    this.markConsumed(bot)
    this.dequeueCount += 1
    this.onDequeued(bot.id)
    return task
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
    const task = this.pickNext(list)
    if (task === undefined) return

    const bypassCandidate = this.bucket(bot.id).find(task => task.state === TaskState.QUEUED && task.bypass === true)
    if (bypassCandidate === undefined && this.inflightOf(bot) !== undefined) return

    // 离线 Bot：消息留队，等上线或超时（超时由 sweep 按 unreachable 处理）
    if (this.bots.statusOf(bot) === 'offline') {
      this.log.info('%s 离线，%d 条留队', bot.name, list.filter(t => t.state === TaskState.QUEUED).length)
      return
    }

    if (this.isBusy(bot)) {
      this.log.info('%s 正在跑回合，留队等边界', bot.name)
      return
    }

    // 节流：超过就下一轮再试。但 foreground 例外——它是用来「打断等待」的，
    // 不该被每分钟配额挡住，否则高优先级只是排队顺序更好看而已。
    const bypassing = task.bypass === true
    if (!bypassing && this.consumedLastMinute(bot) >= this.throttlePerMinute && (task.priority ?? 'interactive') !== 'foreground') {
      return
    }

    this.locked.add(bot.id)
    const claimed = this.claimNext(bot)
    if (claimed === undefined) { this.locked.delete(bot.id); return }
    // 群消息：投递前先登记回复等待者，回合结束时把这一轮 assistant 文本回填进群历史。
    const wantsGroupReply = claimed.groupId !== undefined
      && this.onGroupReply !== undefined
      && typeof this.bots.awaitReply === 'function'
    if (wantsGroupReply) {
      this.bots.awaitReply(bot.sessionId, claimed.id)
        .then(text => {
          try { this.onGroupReply({ task: claimed, reply: String(text ?? '') }) } catch (error) {
            this.log.warn('群回复回填失败：%s', String(error?.message ?? error))
          }
        })
        .catch(() => { /* 等待者被摘掉时不回填 */ })
    }
    try {

      const result = await this.bots.deliver(bot, { text: claimed.text, traceId: claimed.traceId })
      if (!result.delivered) {
        if (wantsGroupReply) this.bots.dropReplyWaiter?.(bot.sessionId, claimed.id)
        claimed.error = result.error
        if (claimed.attempts >= MAX_ATTEMPTS) {
          claimed.state = TaskState.DISCARDED
          claimed.discardedAt = Date.now()
          claimed.discardReason = 'attempts-exhausted'
          this.releaseClaim(claimed, 'discarded')
          this.settleWaiter(claimed, 'discarded')
          this.log.warn('尝试 %d 次仍失败 → discarded：%s', claimed.attempts, bot.name)
        } else {
          claimed.state = TaskState.QUEUED
          this.releaseClaim(claimed, 'released')
          const wait = Math.min(BACKOFF_BASE_MS * 2 ** Math.max(0, claimed.attempts - 1), BACKOFF_CAP_MS)
          claimed.nextAttemptAt = Date.now() + wait
          this.log.warn('投递失败（第 %d 次），%dms 后重试：%s', claimed.attempts, wait, String(result.error))
        }
        if (claimed.state === TaskState.DISCARDED) this.splitBack(claimed, bot)
      }
    } catch (error) {
      if (wantsGroupReply) this.bots.dropReplyWaiter?.(bot.sessionId, claimed.id)
      claimed.error = String(error)
      claimed.state = claimed.attempts >= MAX_ATTEMPTS ? TaskState.DISCARDED : TaskState.QUEUED
      this.releaseClaim(claimed, claimed.state === TaskState.DISCARDED ? 'discarded' : 'released')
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
            if (now - lastProgress < this.unreachableMs) continue
            task.state = TaskState.FAILED
            this.releaseClaim(task, 'failed')
            this.settleWaiter(task, 'failed')
            task.error = 'unreachable'
            task.timedOutAt = now
            changed = true
            this.log.warn('已发出且目标离线 %ds → failed:unreachable（%s）', Math.round(this.unreachableMs / 1000), botId)
            continue
          }
          if (!gateOpen || now - lastProgress < this.stalledMs) continue
          task.state = TaskState.FAILED
          this.releaseClaim(task, 'failed')
          this.settleWaiter(task, 'failed')
          task.error = 'stalled'
          task.timedOutAt = now
          changed = true
          this.log.warn('已发出 %ds 无进展 → failed:stalled（%s）', Math.round(this.stalledMs / 1000), botId)
          continue
        }
        if (task.state !== TaskState.QUEUED) continue

        // 不可达：从入队算 60 秒
        if (offline) {
          if (now - task.createdAt < this.unreachableMs) continue
          task.state = TaskState.FAILED
          this.releaseClaim(task, 'failed')
          this.settleWaiter(task, 'failed')
          task.error = 'unreachable'
          task.timedOutAt = now
          changed = true
          this.log.warn('离线 %ds 未投 → failed:unreachable（%s）', Math.round(this.unreachableMs / 1000), botId)
          if (this.splitBack(task, bot) > 0) changed = true
          continue
        }

        // 可达：门控打开 + 600 秒无进展 才判 stalled
        if (!gateOpen || now - lastProgress < this.stalledMs) continue
        task.state = TaskState.FAILED
        this.releaseClaim(task, 'failed')
        this.settleWaiter(task, 'failed')
        task.error = 'stalled'
        task.timedOutAt = now
        changed = true
        this.log.warn('%ds 无进展 → failed:stalled（%s）', Math.round(this.stalledMs / 1000), botId)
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

  /**
   * 队列/历史分离（对齐 DS Bot 的 ready 与 works 两张表）：
   * 活任务留在 state.queue；终态搬到只增不裁的 state.history，最多保留 historyLimit 条。
   * 这样 prune 永远碰不到活队列，计数也不会因为裁剪而失真。
   */
  /**
   * Bot 被删除时：把它名下所有未终态任务移进 orphan 池，保留原文可捞回。
   * 不做这件事的话，任务会永远停在 queued 并指向一个不存在的 Bot（幽灵任务）。
   */
  orphanBot(botId, reason = 'bot-removed') {
    const state = this.state()
    const list = this.bucket(botId)
    const leftovers = list.filter(task => task.state !== TaskState.SETTLED
      && task.state !== TaskState.FAILED
      && task.state !== TaskState.DISCARDED
      && task.state !== TaskState.CANCELLED)
    for (const task of leftovers) {
      task.state = TaskState.ORPHAN
      this.releaseClaim(task, 'orphan')
      task.error = reason
      task.orphanedAt = Date.now()
      this.settleWaiter(task, 'orphan', { error: reason })
      state.orphans.push(task)
    }
    // 关键：任务对象同时存在于内存桶和 state.queue 数组里，两处都要摘
    if (leftovers.length > 0) {
      const ids = new Set(leftovers.map(task => task.id))
      state.queue = state.queue.filter(task => !ids.has(task.id))
    }
    this.queues.delete(botId)
    if (leftovers.length > 0) {
      this.log.warn('Bot 已删除，%d 条在途任务移入 orphan 池：%s', leftovers.length, botId)
      this.store.save(state)
    }
    return leftovers.length
  }

  prune() {
    const state = this.state()
    const finished = [TaskState.SETTLED, TaskState.MERGED, TaskState.FAILED, TaskState.DISCARDED]
    const done = state.queue.filter(task => finished.includes(task.state))
    if (done.length === 0) return
    const ids = new Set(done.map(task => task.id))
    state.queue = state.queue.filter(task => !ids.has(task.id))
    state.history.push(...done)
    if (state.history.length > (this.historyLimit ?? 500)) {
      state.history = state.history.slice(-(this.historyLimit ?? 500))
    }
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
      original.deadline = Date.now() + this.stalledMs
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
      task.lastConsumedSeq = task.lastDeliveredSeq ?? task.lastConsumedSeq
      this.transition(task, TaskState.SETTLED)
      task.settledAt = Date.now()
      this.releaseClaim(task, 'settled')
      changed = true
      this.settleWaiter(task, 'settled')
    }
    if (changed) {
      this.queues.set(bot.id, list.filter(task => task.state !== TaskState.SETTLED))
      this.store.save(this.state())
    }
    void this.pump(bot)
  }

  /** 统计基线：清零历史（活队列不动），之后看计数就不会被历史遗留误导。 */
  resetStats(reason) {
    const state = this.state()
    const cleared = { history: state.history.length, orphans: state.orphans.length }
    state.history = []
    state.orphans = []
    for (const task of state.queue) {
      if (task.state === TaskState.SETTLED || task.state === TaskState.FAILED || task.state === TaskState.DISCARDED) {
        task.removedByReset = true
      }
    }
    state.queue = state.queue.filter(task => task.removedByReset !== true)
    state.statsSince = Date.now()
    state.statsResetReason = reason ?? 'manual'
    this.store.save(state)
    this.log.info('统计基线已清零：history %d 条、orphans %d 条', cleared.history, cleared.orphans)
    return { clearedHistory: cleared.history, clearedOrphans: cleared.orphans, since: state.statsSince }
  }

  /** 统计基线时间（null 表示从未清零，计数含全部历史）。 */
  statsSince() {
    return this.state().statsSince ?? undefined
  }

  /** 注册等待者：send 用它在任务终态时拿到结果，不会死等。 */
  waitFor(taskId, timeoutMs = 180_000) {
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        this.waiters.delete(taskId)
        resolve({ state: 'timeout', taskId, timedOut: true })
      }, timeoutMs)
      timer.unref?.()
      this.waiters.set(taskId, result => {
        clearTimeout(timer)
        this.waiters.delete(taskId)
        resolve(result)
      })
    })
  }

  /** 任务进入终态时唤醒等待者（settled / failed / discarded / cancelled）。 */
  settleWaiter(task, state, extra = {}) {
    const waiter = this.waiters.get(task.id)
    if (waiter === undefined) return
    waiter({ state, taskId: task.id, error: task.error, ...extra })
  }

  dispose() {
    if (this.sweeper !== undefined) clearInterval(this.sweeper)
    this.store.save(this.state())
  }
}
