// 组织骨架：展开、校验、提示词边界。
import assert from 'node:assert/strict'
import { planFromSkeleton, validatePlan, instructionsFor } from '../src/host/org.js'

const skeleton = {
  title: '文案组',
  skeleton: {
    lead: { name: '主管', duty: '派活汇总', output: '排期表' },
    build: [
      { name: '选题', duty: '出选题', output: '清单' },
      { name: '文案', duty: '写稿', output: '脚本' },
    ],
    review: { name: '质检', duty: '挑毛病', output: '通过或打回' },
    guard: { name: '合规', duty: '卡红线', output: '通过与风险' },
  },
}

const members = planFromSkeleton(skeleton)
assert.equal(members.length, 5)
assert.equal(members[0].slot, 'lead')
console.log('✅ 展开：1 组长 + 2 生产 + 质检 + 合规')

const ok = validatePlan(members)
assert.equal(ok.ok, true, JSON.stringify(ok.errors))
console.log('✅ 校验：结构齐全通过')

const noReview = validatePlan(members.filter(item => item.slot !== 'review'))
assert.equal(noReview.ok, false)
assert.ok(noReview.errors.some(item => item.includes('质检')))
console.log('✅ 缺质检：拒绝')

const twoLead = validatePlan([...members, { name: '副主管', slot: 'lead', duty: 'x' }])
assert.equal(twoLead.ok, false)
console.log('✅ 两个组长：拒绝')

const dup = validatePlan([...members, { name: '文案', slot: 'build', duty: 'y' }])
assert.equal(dup.ok, false)
assert.ok(dup.errors.some(item => item.includes('重名')))
console.log('✅ 重名：拒绝')

const tooMany = validatePlan(members, { maxMembers: 3 })
assert.equal(tooMany.ok, false)
console.log('✅ 超上限：拒绝')

const prompt = instructionsFor(members[2], '文案组')
assert.ok(prompt.includes('文案'), '提示词应含名字')
assert.ok(prompt.includes('超出范围退回组长'), '生产位要有边界')
const reviewPrompt = instructionsFor(members[3], '文案组')
assert.ok(reviewPrompt.includes('最多打回 2 次'), '质检要有打回上限')
console.log('✅ 提示词：含职责、产物与边界')

console.log('\n组织骨架：6/6 通过')
