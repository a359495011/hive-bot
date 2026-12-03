// call / result：收件人只认显式 to，不解析正文 @。
import assert from 'node:assert/strict'
import { GroupService } from '../src/host/groups.js'

const state = { groups: [], messages: [], deliveries: [], waits: [] }
const store = { state, save() {}, load() { return state } }
const botA = { id: 'bot-a', name: '甲' }
const botB = { id: 'bot-b', name: '乙' }
const botC = { id: 'bot-c', name: '丙' }
const bots = {
  find: key => ({ 'bot-a': botA, 'bot-b': botB, 'bot-c': botC, '甲': botA, '乙': botB, '丙': botC })[key],
  list: () => [botA, botB, botC],
}
const captured = []
const queue = { enqueue: (bot, input) => { captured.push({ bot, input }); return { accepted: true } } }
const groups = new GroupService(bots, store, { queue }, { info() {}, warn() {} })
groups.create({ name: '测试群', members: ['甲', '乙'] })

const before = captured.length
const call = await groups.post({ group: '测试群', text: '正文 @丙 不算数', fromBot: '甲', kind: 'call', to: ['乙'], callId: 'call-1' })
assert.equal(call.deliveries.length, 1)
assert.equal(captured.length, before + 1)
assert.equal(captured.at(-1).bot.name, '乙')
assert.equal(call.message.route, 'call')
assert.equal(call.message.callId, 'call-1')
console.log('✅ call：只投 to 里的人（正文 @丙 被忽略）')

await assert.rejects(
  () => groups.post({ group: '测试群', text: 'x', fromBot: '甲', kind: 'call', to: ['丙'] }),
  /必须指定 to/,
)
console.log('✅ call：to 不是成员时被拒')

console.log('\ncall/result 路由：2/2 通过')
