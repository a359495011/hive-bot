// 记忆整理：重复合并、超限下沉、pinned 不淘汰、预算按窗口 2%。
import assert from 'node:assert/strict'
import { tidyScope, normalize, budgetBytes, isPinned, MIN_BUDGET_BYTES } from '../src/host/memory-tidy.js'

assert.equal(normalize('汇报：先给结论。'), '汇报先给结论')
console.log('✅ 归一化去掉标点与空白')

assert.equal(isPinned({ text: '[pin] 客户叫李姐' }), true)
assert.equal(isPinned({ text: '普通记忆' }), false)
console.log('✅ pinned 识别')

assert.equal(budgetBytes(1_000_000), 20_000)
assert.equal(budgetBytes(50_000), MIN_BUDGET_BYTES)
console.log('✅ 预算 = 窗口 2%，下限 4KB')

const dup = tidyScope([
  { id: 'a', text: '汇报先给结论，再给理由', addedAt: 1 },
  { id: 'b', text: '汇报先给结论 再给理由。', addedAt: 2 },
  { id: 'c', text: '客户叫李姐', addedAt: 3 },
])
assert.equal(dup.kept.length, 2)
assert.equal(dup.kept.find(item => item.id === 'b') !== undefined, true, '应保留较新的那条')
assert.equal(dup.retired.length, 1)
assert.equal(dup.retired[0].reason, 'duplicate')
console.log('✅ 重复合并：保留较新，旧的退役（不删除）')

const pinned = tidyScope([
  { id: 'p', text: '[pin] 绝对不能忘的事', addedAt: 1 },
  { id: 'x', text: '旧事一', addedAt: 2 },
  { id: 'y', text: '旧事二', addedAt: 3 },
], { maxEntries: 2 })
assert.equal(pinned.kept.length, 2)
assert.ok(pinned.kept.some(item => item.id === 'p'), 'pinned 必须留下')
assert.equal(pinned.retired[0].reason, 'over-budget')
console.log('✅ 超限时优先下沉非 pinned')

const allPinned = tidyScope([
  { id: 'p1', text: '[pin] 一', addedAt: 1 },
  { id: 'p2', text: '[pin] 二', addedAt: 2 },
], { maxEntries: 1 })
assert.equal(allPinned.kept.length, 2, '全是 pinned 时宁可超限')
console.log('✅ 全 pinned：宁可超限不淘汰')

console.log('\n记忆整理：6/6 通过')
