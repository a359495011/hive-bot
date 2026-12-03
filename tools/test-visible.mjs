// visible 零唤醒：Bot 发言只进账本，正文 @ 不产生任何投递。
import assert from 'node:assert/strict'
import { GroupService } from '../src/host/groups.js'

const state = { groups: [], messages: [], deliveries: [], waits: [] }
const store = { state, save() {}, load() { return state } }
const botA = { id: 'bot-a', name: '甲' }
const botB = { id: 'bot-b', name: '乙' }
const bots = {
  find: key => ({ 'bot-a': botA, 'bot-b': botB, '甲': botA, '乙': botB })[key],
  list: () => [botA, botB],
}
const captured = []
const queue = { enqueue: (bot, input) => { captured.push(input); return { accepted: true } } }
const log = { info() {}, warn() {} }

const groups = new GroupService(bots, store, { queue }, log)
groups.create({ name: '测试群', members: ['甲', '乙'], protocol: 'legacy' })

const before = captured.length
const result = await groups.post({ group: '测试群', text: '@乙 你看下', fromBot: '甲', kind: 'visible' })
assert.equal(result.deliveries.length, 0, 'visible 不应有投递')
assert.equal(captured.length, before, 'visible 不应入队')
assert.equal(result.message.route, 'visible')
assert.equal(result.message.kind, 'visible')
assert.equal(state.messages.at(-1).text, '@乙 你看下')
console.log('✅ visible：@ 不产生投递，消息进账本')

// 默认（无 kind）保持旧行为，避免打乱现有群
const legacy = await groups.post({ group: '测试群', text: '@乙 看下', fromBot: '甲' })
assert.ok(legacy.deliveries.length > 0, '默认行为应仍投递')
console.log('✅ 默认行为不变：仍按 @ 投递')

console.log('\nvisible 零唤醒：2/2 通过')
