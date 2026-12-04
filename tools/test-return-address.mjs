// 回信地址：人发 → room:<id>；Bot 委派 → bot:<id>；回复的 to 来自 task.returnAddress。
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
const queue = { enqueue: (bot, input) => { captured.push({ bot, input }); return { accepted: true } } }
const log = { info() {}, warn() {} }

const groups = new GroupService(bots, store, { queue }, log)
groups.create({ name: '测试群', members: ['甲', '乙'], protocol: 'legacy' })

await groups.post({ group: '测试群', text: '人发的' })
assert.equal(captured.at(-1).input.returnAddress, `room:${state.groups[0].id}`)
console.log('✅ 人发消息 → room:<id>')

await groups.post({ group: '测试群', text: '乙 看下', fromBot: '甲' })
assert.equal(captured.at(-1).input.returnAddress, 'bot:bot-a')
console.log('✅ Bot 委派 → bot:<调用者>')

// 回复的 to 来自任务上的 returnAddress
groups.recordReply({ task: { ...captured.at(-1).input, botId: 'bot-b', groupId: state.groups[0].id, targetBotId: 'bot-b', returnAddress: 'bot:bot-a', messageId: 'm' }, reply: '结果' })
const last = state.messages.at(-1)
assert.equal(last.to, 'bot:bot-a')
assert.equal(last.route, 'reply')
console.log('✅ 回复的 to = task.returnAddress')

console.log('\n回信地址：3/3 通过')
