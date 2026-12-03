/**
 * 等待图：Bot 之间「我等你」的关系，用来防死锁。
 *
 * 对应 DS Bot 的 `waits` 表 + `detectWaitCycle` 的思路，但实现是我们自己的：
 * 内存图 + 落盘数组，不引 sqlite，不做跨进程锁。
 *
 * 语义：A 调用 B 并且**等结果**时才建边 A→B；建边前做环检测，
 * 成环说明「A 等 B、B 又等 A」，此时应当拒绝，而不是让两个 Bot 互相卡死。
 *
 * @module @local/hive-bot/host/wait-graph
 */

export class WaitGraph {
  /**
   * @param {import('./store.js').BotStore} store
   * @param {ReturnType<import('@deepseek-ai/cordis').Context['logger']>} log
   */
  constructor(store, log) {
    this.store = store
    this.log = log
  }

  state() {
    const state = this.store.state ?? this.store.load()
    state.waits ??= []
    return state
  }

  /** 当前所有边（用于诊断）。 */
  edges() {
    return this.state().waits.map(wait => ({
      from: wait.from, to: wait.to, kind: wait.kind, at: wait.createdAt,
      ...wait.roomId === undefined ? {} : { roomId: wait.roomId },
      ...wait.callId === undefined ? {} : { callId: wait.callId },
      ...wait.returnAddress === undefined ? {} : { returnAddress: wait.returnAddress },
      ...wait.traceId === undefined ? {} : { traceId: wait.traceId },
    }))
  }

  /** 从 start 出发能否走回 target（BFS）。 */
  reaches(start, target) {
    const waits = this.state().waits
    const seen = new Set([start])
    const queue = [start]
    while (queue.length > 0) {
      const current = queue.shift()
      for (const wait of waits) {
        if (wait.from !== current) continue
        if (wait.to === target) return [current, target]
        if (seen.has(wait.to)) continue
        seen.add(wait.to)
        queue.push(wait.to)
      }
    }
    return undefined
  }

  /**
   * 建一条等待边；若会成环则抛错（不建边）。
   * @param {string} from - 等待方 botId
   * @param {string} to - 被等待方 botId
   * @param {string} kind - call / ask / approval
   * @param {{roomId?:string, callId?:string, returnAddress?:string, traceId?:string}} [meta] - 协议 v2 的上下文
   */
  acquire(from, to, kind = 'call', meta = {}) {
    if (!['call', 'ask', 'approval'].includes(kind)) {
      const error = new Error(`未知等待类型：${kind}`)
      error.code = 'INVALID_ARG'
      throw error
    }
    if (from === to) {
      const error = new Error('不能等待自己')
      error.code = 'INVALID_ARG'
      throw error
    }
    const cycle = this.reaches(to, from)
    if (cycle !== undefined) {
      const error = new Error(`会形成等待环：${[from, ...cycle].join(' → ')}`)
      error.code = 'DEADLOCK'
      this.log.warn('拒绝建立等待边（成环）：%s -> %s', from, to)
      throw error
    }
    const state = this.state()
    // 有 callId 就留一条委派记录：边可以拆，记录留着可查。
    if (meta.callId !== undefined) this.recordCall(String(meta.callId), { from, to, roomId: meta.roomId })
    // 路由不可变：同一个 callId 建过边后，不能再改 from/to。
    if (meta.callId !== undefined) {
      const sameCall = state.waits.find(wait => wait.callId === String(meta.callId))
      if (sameCall !== undefined) {
        if (sameCall.from !== from || sameCall.to !== to) {
          const error = new Error(`callId ${String(meta.callId)} 的路由不可变（已有 ${sameCall.from} → ${sameCall.to}）`)
          error.code = 'IMMUTABLE_ROUTE'
          this.log?.warn?.('拒绝改写委派路由：%s', String(meta.callId))
          throw error
        }
        return true
      }
    }
    // 去重：同一 (from,to,kind,roomId) 已有开边时直接认作已建立，不再压栈。
    const roomKey = meta.roomId === undefined ? undefined : String(meta.roomId)
    const existing = state.waits.find(wait =>
      wait.from === from && wait.to === to && wait.kind === kind
      && (wait.roomId === undefined ? undefined : String(wait.roomId)) === roomKey)
    if (existing !== undefined) {
      this.log?.info?.('等待边已存在，跳过重复建立：%s -> %s（%s）', from, to, kind)
      return true
    }
    state.waits.push({
      from, to, kind, createdAt: Date.now(),
      ...meta.roomId === undefined ? {} : { roomId: String(meta.roomId) },
      ...meta.callId === undefined ? {} : { callId: String(meta.callId) },
      ...meta.returnAddress === undefined ? {} : { returnAddress: String(meta.returnAddress) },
      ...meta.traceId === undefined ? {} : { traceId: String(meta.traceId) },
    })
    this.store.save(state)
    return true
  }

  /** 拆边（无论成败都要调，否则会留下幽灵边）。 */
  release(from, to) {
    const state = this.state()
    state.waits = state.waits.filter(wait => !(wait.from === from && wait.to === to))
    this.store.save(state)
  }

  /** 委派记录：callId 唯一，边可以拆，记录留着可查。 */
  calls() {
    const state = this.state()
    state.calls ??= []
    return state.calls
  }

  recordCall(callId, meta = {}) {
    if (typeof callId !== 'string' || callId === '') return undefined
    const list = this.calls()
    const existing = list.find(item => item.callId === callId)
    if (existing !== undefined) return existing
    const record = {
      callId,
      from: meta.from ?? '',
      to: meta.to ?? '',
      ...meta.roomId === undefined ? {} : { roomId: String(meta.roomId) },
      status: 'open',
      createdAt: Date.now(),
      settledAt: undefined,
      resultRef: undefined,
    }
    list.push(record)
    return record
  }

  settleCall(callId, resultRef) {
    const record = this.calls().find(item => item.callId === callId)
    if (record === undefined) return undefined
    record.status = 'done'
    record.settledAt = Date.now()
    if (resultRef !== undefined) record.resultRef = String(resultRef)
    return record
  }

  /** 按 callId 拆边：一次委派结算后只清它自己那条。 */
  releaseByCall(callId, resultRef) {
    if (typeof callId !== 'string' || callId === '') return 0
    const state = this.state()
    const before = state.waits.length
    state.waits = state.waits.filter(wait => wait.callId !== callId)
    const removed = before - state.waits.length
    this.settleCall(callId, resultRef)
    if (removed > 0) this.store.save(state)
    return removed
  }

  /** Bot 被删除时，清掉与它相关的所有边。 */
  releaseAll(botId) {
    const state = this.state()
    const before = state.waits.length
    state.waits = state.waits.filter(wait => wait.from !== botId && wait.to !== botId)
    if (state.waits.length !== before) this.store.save(state)
  }
}
