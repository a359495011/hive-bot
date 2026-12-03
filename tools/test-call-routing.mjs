// call/result：收件人只认 to；call 建等待边，result 结算；成环即拒。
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
const graph = {
  acquired: [], released: [], failNext: false,
  acquire(from, to, kind, meta) {
    if (this.failNext) { const e = new Error('会形成等待环'); e.code = 'DEADLOCK'; throw e }
    this.acquired.push({ from, to, kind, ...meta })
  },
  releaseByCall(callId, ref) { this.released.push({ callId, ref }) },
}
const groups = new GroupService(bots, store, { queue, waits: () => graph }, { info() {}, warn() {} })
groups.create({ name: '测试群', members: ['甲', '乙'] })

const before = captured.length
const call = await groups.post({ group: '测试群', text: '正文 @丙 不算数', fromBot: '甲', kind: 'call', to: ['乙'], callId: 'call-1' })
assert.equal(call.deliveries.length, 1)
assert.equal(captured.at(-1).bot.name, '乙')
assert.equal(graph.acquired.length, 1)
assert.equal(graph.acquired[0].callId, 'call-1')
assert.equal(graph.acquired[0].returnAddress, 'bot:bot-a')
console.log('✅ call：只投 to 里的人，并建等待边')

await groups.post({ group: '测试群', text: '结果', fromBot: '乙', kind: 'result', to: ['甲'], callId: 'call-1' })
assert.equal(graph.released.length, 1)
assert.equal(graph.released[0].callId, 'call-1')
console.log('✅ result：结算对应 call')

await assert.rejects(
  () => groups.post({ group: '测试群', text: 'x', fromBot: '甲', kind: 'call', to: ['丙'] }),
  /必须指定 to/,
)
console.log('✅ call：to 不是成员时被拒')

graph.failNext = true
await assert.rejects(
  () => groups.post({ group: '测试群', text: 'y', fromBot: '甲', kind: 'call', to: ['乙'], callId: 'call-2' }),
  /等待环/,
)
console.log('✅ call：成环直接抛，不投递')

console.log('\ncall/result：4/4 通过')
