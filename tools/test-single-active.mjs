// 单前台不变量：同一 Bot 多条活跃 work 时，多出来的标 duplicateActive。
import assert from 'node:assert/strict'
import { TurnQueue } from '../src/host/turn-queue.js'

const state = {
  queue: [
    { id: 'task-1', workId: 'w1', botId: 'b1', state: 'inflight', key: 'k1' },
    { id: 'task-2', workId: 'w2', botId: 'b1', state: 'delivered', key: 'k2' },
    { id: 'task-3', workId: 'w3', botId: 'b1', state: 'queued', key: 'k3' },
  ],
  history: [], orphans: [], throttle: {},
}
const store = { state, save() {}, load() { return state } }
const bots = { find: () => ({ id: 'b1', name: '甲' }), statusOf: () => 'idle' }
const log = { info() {}, warn() {} }
const q = new TurnQueue(bots, store, {}, log)

q.restore()

const orphans = state.orphans
assert.equal(orphans.length, 3, `残留应全部进 orphan，实际 ${orphans.length}`)
const flagged = orphans.filter(item => item.duplicateActive === true)
assert.equal(flagged.length, 2, `3 条活跃应只有第 1 条不被标，实际标记 ${flagged.length}`)
assert.ok(orphans.every(item => item.needsVerification === true))
assert.ok(orphans.every(item => item.workId !== undefined))
console.log(`✅ 3 条残留全部标 needsVerification，其中 ${flagged.length} 条 duplicateActive`)
console.log('\n单前台不变量：1/1 通过')
