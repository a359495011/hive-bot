// 复核三态：证据齐才放行；超时/目标不明一律转人；复核失败≠拒绝。
import assert from 'node:assert/strict'
import { reviewApproval, evidenceForApproval, ReviewError, Verdict, REVIEW_TIMEOUT_MS } from '../src/host/review.js'

const full = { actionKnown: true, targetKnown: true, contextComplete: true, policyAllows: true }
assert.equal(reviewApproval(full).verdict, Verdict.ALLOWED)
assert.equal(reviewApproval(full).needsHuman, false)
console.log('✅ 证据齐全：放行')

assert.equal(reviewApproval({ ...full, targetKnown: false }).verdict, Verdict.TARGET_UNKNOWN)
assert.equal(reviewApproval({ ...full, targetKnown: false }).needsHuman, true)
console.log('✅ 目标不明：转人')

assert.equal(reviewApproval({ ...full, contextComplete: false }).verdict, Verdict.EVIDENCE_INCOMPLETE)
assert.equal(reviewApproval({ ...full, policyAllows: false }).needsHuman, true)
console.log('✅ 证据不全 / 策略未允许：转人')

assert.equal(reviewApproval({ ...full, timedOut: true }).verdict, Verdict.EVIDENCE_INCOMPLETE)
assert.equal(reviewApproval({ ...full, timedOut: true }).needsHuman, true)
console.log('✅ 超时：不放行，转人')

const error = new ReviewError('TIMEOUT', '复核没跑完')
assert.equal(error.name, 'ReviewError')
assert.equal(REVIEW_TIMEOUT_MS, 30000)
console.log('✅ ReviewError 与 30s 超时常量')

const autoNode = { type: 'task', bot: '甲', prompt: '写 3 条卖点', policy: 'auto' }
const autoEvidence = evidenceForApproval({ node: autoNode, botExists: true, upstreamOutputs: ['素材'] })
assert.equal(autoEvidence.actionKnown, true)
assert.equal(autoEvidence.targetKnown, true)
assert.equal(autoEvidence.contextComplete, true)
assert.equal(autoEvidence.policyAllows, true)
assert.equal(reviewApproval(autoEvidence).verdict, Verdict.ALLOWED)
console.log('✅ 证据收集：齐全的任务节点 → 放行')

const missingBot = evidenceForApproval({ node: { ...autoNode, bot: '不存在' }, botExists: false })
assert.equal(missingBot.targetKnown, false)
assert.equal(reviewApproval(missingBot).verdict, Verdict.TARGET_UNKNOWN)
console.log('✅ 证据收集：Bot 不存在 → 目标不明')

const emptyUpstream = evidenceForApproval({ node: autoNode, botExists: true, upstreamOutputs: ['素材', '  '] })
assert.equal(emptyUpstream.contextComplete, false)
assert.equal(reviewApproval(emptyUpstream).verdict, Verdict.EVIDENCE_INCOMPLETE)
console.log('✅ 证据收集：上游有空产出 → 证据不全')

const approvalNode = evidenceForApproval({ node: { type: 'approval', prompt: '请批准' }, botExists: false })
assert.equal(approvalNode.actionKnown, true)
assert.equal(approvalNode.targetKnown, true)
assert.equal(reviewApproval(approvalNode).needsHuman, true)
console.log('✅ 审批节点无 policy：仍转人')

console.log('\n复核：9/9 通过')