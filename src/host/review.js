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
 * 从审批节点与上游产出里收集证据。纯函数，不做判断，只如实报告「知不知道」。
 *
 * - actionKnown：节点有 prompt（或本身就是 approval 节点，动作即「批准」）
 * - targetKnown：审批节点无目标；其余节点必须给出存在的 bot
 * - contextComplete：上游产出全部非空（没有上游也算完整）
 * - policyAllows：node.policy 明确写了 routine-auto / auto
 */
export function evidenceForApproval({ node, botExists, upstreamOutputs = [] } = {}) {
  const prompt = typeof node?.prompt === 'string' ? node.prompt.trim() : ''
  const isApproval = node?.type === 'approval'
  const outputs = Array.isArray(upstreamOutputs) ? upstreamOutputs : []
  return {
    actionKnown: isApproval || prompt !== '',
    targetKnown: isApproval ? true : (typeof node?.bot === 'string' && node.bot !== '' && botExists === true),
    contextComplete: outputs.every(item => typeof item === 'string' && item.trim() !== ''),
    policyAllows: node?.policy === 'routine-auto' || node?.policy === 'auto',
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
