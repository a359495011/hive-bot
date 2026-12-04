// 建人模型预检：没有 provider/model 就拒绝，不建出答不了话的角色。
import assert from 'node:assert/strict'
import { createOrganization } from '../src/host/org.js'

const skeleton = {
  title: '冒烟组',
  skeleton: {
    lead: { name: '主管', duty: '派活' },
    build: [{ name: '干活的', duty: '干活' }],
    review: { name: '质检', duty: '挑毛病' },
  },
}

const calls = { create: 0, remove: 0 }
const bots = {
  find: () => undefined,
  create: async () => { calls.create += 1; return { id: 'b1' } },
  remove: async () => { calls.remove += 1 },
}
const groups = { create: () => ({ id: 'g1' }), find: () => undefined, remove: () => true }

const noModel = await createOrganization({ skeleton, bots, groups })
assert.equal(noModel.ok, false)
assert.ok(noModel.errors.some(e => e.includes('模型')))
assert.equal(calls.create, 0, '没有模型时不应创建任何 Bot')
console.log('✅ 没模型：拒绝建人，一条也没建')

const blank = await createOrganization({ skeleton, bots, groups, defaultModel: { provider: '', model: '' } })
assert.equal(blank.ok, false)
console.log('✅ 空字符串模型：同样拒绝')

const okCase = await createOrganization({ skeleton, bots, groups, defaultModel: { provider: 'deepseek-official', model: 'deepseek-flash' } })
assert.equal(okCase.ok, true)
assert.equal(calls.create, 3)
console.log('✅ 有模型：正常建出 3 个岗位')

console.log('\n模型预检：3/3 通过')
