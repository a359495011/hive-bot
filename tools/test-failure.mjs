// 失败分类：网络/超时/限流可重试；工具拒绝/配额/输入问题转人；取消终态。
import assert from 'node:assert/strict'
import { classifyFailure, FailureKind } from '../src/host/failure.js'

const cases = [
  [{ message: 'read ECONNRESET' }, FailureKind.NETWORK, true, false],
  [{ message: 'request timed out after 60s' }, FailureKind.TIMEOUT, true, false],
  [{ status: 429, message: 'rate limit' }, FailureKind.RATE_LIMIT, true, false],
  [{ status: 402, message: 'insufficient balance' }, FailureKind.QUOTA, false, true],
  [{ code: 'E_TOOL_DENIED', message: '不在 allowedTools 内' }, FailureKind.TOOL_DENIED, false, true],
  [{ message: "I can't help with that" }, FailureKind.MODEL_REFUSED, false, false],
  [{ message: 'task canceled by user' }, FailureKind.CANCELLED, false, false],
  [{ message: 'invalid input: field missing' }, FailureKind.INVALID_INPUT, false, true],
  [{ message: 'something weird' }, FailureKind.UNKNOWN, false, true],
]

for (const [input, kind, retryable, needsHuman] of cases) {
  const got = classifyFailure(input)
  assert.equal(got.kind, kind, JSON.stringify(input))
  assert.equal(got.retryable, retryable)
  assert.equal(got.needsHuman, needsHuman)
  console.log(`✅ ${kind} retry=${retryable} human=${needsHuman}`)
}

console.log(`\n失败分类：${cases.length}/${cases.length} 通过`)
