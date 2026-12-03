// 双写：消息/投递/回复各记一条事件；没配账本时行为不变。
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
const queue = { enqueue: () => ({ accepted: true }) }
const events = []
const ledger = { append: (groupId, event) => { events.push({ groupId, event }); return { seq: events.length } } }

const groups = new GroupService(bots, store, { queue, ledger }, { info() {}, warn() {} })
groups.create({ name: '测试群', members: ['甲', '乙'], protocol: 'legacy' })

await groups.post({ group: '测试群', text: '人说话' })
assert.ok(events.some(item => item.event.type === 'message'))
assert.ok(events.some(item => item.event.type === 'delivery'))
const dlv = state.deliveries.at(-1)
assert.ok(dlv.lastDeliveredSeq > 0, '投递任务应带 lastDeliveredSeq')
console.log('✅ 双写：消息 + 投递各一条事件（游标已写）')

const before = events.length
await groups.post({ group: '测试群', text: '只发言', fromBot: '甲', kind: 'visible' })
assert.equal(events.length, before + 1)
assert.equal(events.at(-1).event.type, 'message')
console.log('✅ 双写：visible 只记消息')

groups.recordReply({ task: { groupId: state.groups[0].id, messageId: 'm1', botId: 'bot-b', targetBotId: 'bot-b' }, reply: '结果' })
assert.equal(events.at(-1).event.type, 'reply')
console.log('✅ 双写：回复记 reply 事件')

// 没配账本：不报错，行为不变
const plain = new GroupService(bots, store, { queue }, { info() {}, warn() {} })
await plain.post({ group: '测试群', text: '无账本' })
console.log('✅ 无账本时行为不变')

console.log('\n双写：4/4 通过')
