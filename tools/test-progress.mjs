// 停滞计数：同一进展签名连续 3 次 → stagnation；签名变化即清零。
import assert from 'node:assert/strict'
import { TurnQueue } from '../src/host/turn-queue.js'

const state = { queue: [], history: [], orphans: [], throttle: {} }
const store = { state, save() {}, load() { return state } }
const bot = { id: 'b1', name: '甲', sessionId: 's1' }
const bots = { find: () => bot, statusOf: () => 'running' }
const log = { info() {}, warn() {} }

const q = new TurnQueue(bots, store, {}, log)
const task = { id: 't1', workId: 'w1', botId: 'b1', state: 'inflight' }
q.bucket('b1').push(task)

q.noteProgress(bot, 'sig-a')
assert.equal(task.stagnationCount, 0)
q.noteProgress(bot, 'sig-a')
q.noteProgress(bot, 'sig-a')
assert.equal(task.stagnationCount, 2)
assert.notEqual(task.stagnation, true)
q.noteProgress(bot, 'sig-a')
assert.equal(task.stagnationCount, 3)
assert.equal(task.stagnation, true)
console.log('✅ 同一签名连续 3 次 → stagnation')

q.noteProgress(bot, 'sig-b')
assert.equal(task.stagnationCount, 0)
assert.equal(task.stagnation, false)
assert.equal(task.progressSignature, 'sig-b')
console.log('✅ 签名变化即清零')

console.log('\n停滞计数：2/2 通过')
