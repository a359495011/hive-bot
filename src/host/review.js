/**
 * 审批复核（纯函数）：只有证据齐全才自动放行；拿不准一律转人。
 *
 * 三态：
 *   policy-allowed      证据齐 + 策略允许 → 本次放行
 *   evidence-incomplete 动作/上下文不全 → 转人
 *   target-unknown      目标/去向不明   → 转人
 *
 * 复核失败（超时/异常）是「没判断」，不是「判了不行」——单独用 ReviewError 表达。
 *
 * @module @local/hive-bot/host/review
 */

export const REVIEW_TIMEOUT_MS = 30_000

export const Verdict = Object.freeze({
  ALLOWED: 'policy-allowed',
  EVIDENCE_INCOMPLETE: 'evidence-incomplete',
  TARGET_UNKNOWN: 'target-unknown',
})

export class ReviewError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'ReviewError'
    this.code = code
  }
}

/**
 * @param {{ actionKnown?: boolean, targetKnown?: boolean, contextComplete?: boolean, policyAllows?: boolean, timedOut?: boolean }} input
 * @returns {{ verdict: string, needsHuman: boolean, reason: string }}
 */
export function reviewApproval(input = {}) {
  if (input.timedOut === true) {
    return { verdict: Verdict.EVIDENCE_INCOMPLETE, needsHuman: true, reason: '复核超时：按证据不全处理' }
  }
  if (input.targetKnown !== true) {
    return { verdict: Verdict.TARGET_UNKNOWN, needsHuman: true, reason: '目标或去向无法确认' }
  }
  if (input.actionKnown !== true || input.contextComplete !== true) {
    return { verdict: Verdict.EVIDENCE_INCOMPLETE, needsHuman: true, reason: '动作或上下文不完整' }
  }
  if (input.policyAllows !== true) {
    return { verdict: Verdict.EVIDENCE_INCOMPLETE, needsHuman: true, reason: '策略未明确允许' }
  }
  return { verdict: Verdict.ALLOWED, needsHuman: false, reason: '证据齐全且策略允许，本次放行' }
}
