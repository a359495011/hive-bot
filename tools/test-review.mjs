// 复核三态：证据齐才放行；超时/目标不明一律转人；复核失败≠拒绝。
import assert from 'node:assert/strict'
import { reviewApproval, ReviewError, Verdict, REVIEW_TIMEOUT_MS } from '../src/host/review.js'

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

console.log('\n复核：5/5 通过')
