/**
 * 单回合失控守卫（对标 DS Bot 的 TURN_PAUSED_LOOP，行为层面重写）。
 *
 * 它解决的问题：一个 Bot 可能在一个回合里反复调同一个坏工具，把额度烧完才停。
 * 任务级 attempts 管不到这个——那是「任务重试」，这里是「回合内自伤」。
 *
 * 我们的实现方式（不依赖 DSH 的私有能力）：
 *   1. 订阅 session/event，按 step 统计「这一步所有工具调用是否全错」；
 *   2. 连续 N 步全错，或出现重复的相同调用 / 两步循环 → 标记该会话「应暂停」；
 *   3. 下一个 agent/pre-step 直接 reject → 回合在步边界干净停下（不是 kill）；
 *   4. 暂停原因与统计留在 pauses 里可查，下一次用户消息自动解除。
 *
 * @module @local/hive-bot/host/runaway-guard
 */

/** 连续多少步全错 → 暂停。 */
const DEFAULT_MAX_ERROR_STEPS = 3

/** 同一步里出现多少次相同调用（工具名 + 参数）→ 判为原地打转。 */
const DEFAULT_MAX_REPEAT_CALLS = 3

/** 单步之内连续多少次工具失败 → 立即暂停（步边界惩罚太慢，步内暴走拦不住）。 */
const DEFAULT_MAX_STEP_ERRORS = 4

export class RunawayGuard {
  /**
   * @param {object} options
   * @param {number} [options.maxErrorSteps]
   * @param {number} [options.maxRepeatCalls]
   * @param {ReturnType<import('@deepseek-ai/cordis').Context['logger']>} log
   */
  constructor(options, log) {
    this.maxErrorSteps = options?.maxErrorSteps ?? DEFAULT_MAX_ERROR_STEPS
    this.maxRepeatCalls = options?.maxRepeatCalls ?? DEFAULT_MAX_REPEAT_CALLS
    this.maxStepErrors = options?.maxStepErrors ?? DEFAULT_MAX_STEP_ERRORS
    this.log = log
    /** @type {Map<string, {errorSteps:number, stepCalls:number, stepErrors:number, calls:string[], paused?:string}>} */
    this.sessions = new Map()
    /** 暂停记录（最近 50 条，供查询） */
    this.pauses = []
  }

  row(sessionId) {
    let row = this.sessions.get(sessionId)
    if (row === undefined) {
      row = { errorSteps: 0, stepCalls: 0, stepErrors: 0, calls: [] }
      this.sessions.set(sessionId, row)
    }
    return row
  }

  /** 新一轮用户消息：解除暂停、清零统计。 */
  onTurnStart(sessionId) {
    const row = this.row(sessionId)
    row.errorSteps = 0
    row.stepCalls = 0
    row.stepErrors = 0
    row.calls = []
    if (row.paused !== undefined) {
      this.log.info('会话解除暂停：%s', sessionId)
      row.paused = undefined
    }
  }

  /** 一次工具调用：记调用指纹（参数用于识别原地打转）。 */
  onToolCall(sessionId, name, args) {
    const row = this.row(sessionId)
    row.stepCalls += 1
    const fingerprint = `${name}:${typeof args === 'string' ? args : JSON.stringify(args ?? null)}`
    row.calls.push(fingerprint)
    const repeats = row.calls.filter(call => call === fingerprint).length
    if (repeats >= this.maxRepeatCalls) {
      this.pause(sessionId, `TURN_PAUSED_REPEAT：同一步重复调用 ${name} ${repeats} 次`)
    }
  }

  /** 一次工具结果：步内连续失败到达阈值就立刻暂停，不等步边界。 */
  onToolResult(sessionId, isError) {
    const row = this.row(sessionId)
    if (isError !== true) return
    row.stepErrors += 1
    if (row.stepErrors >= this.maxStepErrors) {
      this.pause(sessionId, `TURN_PAUSED_STEP：单步内连续 ${row.stepErrors} 次工具失败`)
    }
  }

  /** 一步结束：整步全错就累计，否则清零。 */
  onStepEnd(sessionId) {
    const row = this.row(sessionId)
    if (row.stepCalls > 0 && row.stepErrors === row.stepCalls) {
      row.errorSteps += 1
      if (row.errorSteps >= this.maxErrorSteps) {
        this.pause(sessionId, `TURN_PAUSED_LOOP：连续 ${row.errorSteps} 步全部工具失败`)
      }
    } else {
      row.errorSteps = 0
    }
    row.stepCalls = 0
    row.stepErrors = 0
    row.calls = []
  }

  pause(sessionId, reason) {
    const row = this.row(sessionId)
    if (row.paused !== undefined) return
    row.paused = reason
    this.pauses.push({ sessionId, reason, at: Date.now() })
    if (this.pauses.length > 50) this.pauses.shift()
    this.log.warn('回合暂停：%s（%s）', sessionId, reason)
  }

  /** pre-step 时问：这个会话该不该停？返回暂停原因或 undefined。 */
  pausedReason(sessionId) {
    return this.row(sessionId).paused
  }

  /** 暂停时给模型留一句话，下一轮它知道发生了什么。 */
  noteFor(sessionId) {
    const reason = this.pausedReason(sessionId)
    if (reason === undefined) return undefined
    return `[系统] 上一回合因「${reason}」被暂停：不要在同一个错误上继续重试，先说明卡在哪、需要什么。`
  }

  snapshot() {
    return [...this.sessions.entries()]
      .filter(([, row]) => row.paused !== undefined)
      .map(([sessionId, row]) => ({ sessionId, reason: row.paused }))
  }
}
