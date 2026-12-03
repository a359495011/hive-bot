// 群协议开关：新群默认 v2（Bot 发言零唤醒），legacy 群保持旧行为。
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
const groups = new GroupService(bots, store, { queue }, { info() {}, warn() {} })

const v2 = groups.create({ name: 'v2群', members: ['甲', '乙'] })
assert.equal(v2.protocol, 'v2')
const r1 = await groups.post({ group: 'v2群', text: '进度更新', fromBot: '甲' })
assert.equal(r1.deliveries.length, 0, 'v2 群 Bot 发言不应唤醒任何人')
assert.equal(r1.message.route, 'visible')
console.log('✅ v2：Bot 发言零唤醒')

const r2 = await groups.post({ group: 'v2群', text: '人说话' })
assert.ok(r2.deliveries.length > 0, '人发消息仍应唤醒')
console.log('✅ v2：人发消息照常投递')

const legacy = groups.create({ name: '旧群', members: ['甲', '乙'], protocol: 'legacy' })
assert.equal(legacy.protocol, 'legacy')
const r3 = await groups.post({ group: '旧群', text: '乙 看下', fromBot: '甲' })
assert.ok(r3.deliveries.length > 0, 'legacy 群 Bot @ 仍应投递')
console.log('✅ legacy：Bot @ 仍投递')

console.log('\n协议开关：3/3 通过')
