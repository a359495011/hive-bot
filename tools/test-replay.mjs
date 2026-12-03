// 重启重放：未消费的群投递补投一次；第二次调用不再补。
import assert from 'node:assert/strict'
import { TurnQueue } from '../src/host/turn-queue.js'

const state = {
  queue: [],
  history: [],
  orphans: [{ id: 'task-old', workId: 'w1', groupId: 'g1', targetBotId: 'b1', lastConsumedSeq: 2, priority: 'interactive' }],
  throttle: {},
}
const store = { state, save() {}, load() { return state } }
const bot = { id: 'b1', name: '甲' }
const bots = { find: () => bot, statusOf: () => 'offline' }   // 离线：入队但不出队，避免副作用
const log = { info() {}, warn() {} }
const q = new TurnQueue(bots, store, {}, log)

const pending = [{ seq: 3, messageId: 'm3', text: '补投内容' }]
let calls = 0
const count = q.replayOrphans({
  unconsumedFor: query => { calls += 1; assert.equal(query.workId, 'w1'); return pending },
  findBot: () => bot,
})
assert.equal(count, 1)
assert.equal(state.orphans[0].replayed, true)
assert.equal(calls, 1)
const task = state.queue.find(item => item.messageId === 'replay-w1')
assert.ok(task, '未入队')
assert.equal(task.text, '补投内容')
console.log('✅ 未消费：补投一次并标记 replayed')

const again = q.replayOrphans({ unconsumedFor: () => pending, findBot: () => bot })
assert.equal(again, 0)
assert.equal(calls, 1, '第二次不应再查询/补投')
console.log('✅ 已重放：不重复补投')

console.log('\n重启重放：2/2 通过')
