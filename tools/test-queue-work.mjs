// 队列 workId 最小回归：只验「入队带 workId」「按 workId 取消」，不碰真实宿主。
import assert from 'node:assert/strict'
import { TurnQueue } from '../src/host/turn-queue.js'

const state = { queue: [], history: [], orphans: [], throttle: {} }
const store = { state, save() {}, load() { return state } }
const bot = { id: 'bot-1', name: '甲', sessionId: 's-1', offline: false }
const bots = {
  find: key => (key === 'bot-1' || key === '甲' ? bot : undefined),
  statusOf: () => 'idle',
  findBySession: () => bot,
  deliver: async () => ({ delivered: false, error: 'stub' }),
  awaitReply: () => Promise.resolve(''),
  dropReplyWaiter: () => {},
}
const log = { info() {}, warn() {}, error() {} }

const q = new TurnQueue(bots, store, { maxPerBot: 5 }, log)
const r = q.enqueue(bot, { text: '你好', messageId: 'm-1' })
assert.equal(r.accepted, true)
assert.ok(String(r.task.workId).startsWith('work-'), '没有 workId')
assert.equal(r.task.kind, 'foreground')
assert.equal(r.task.returnAddress, 'human')
assert.ok(r.task.revision >= 1, 'revision 没初始化')
console.log(`✅ 入队带 workId：${r.task.workId}`)

const canceled = q.cancel(r.task.workId)
const after = q.state().queue.find(item => item.workId === r.task.workId)
  ?? q.state().history.find(item => item.workId === r.task.workId)
assert.ok(after, '取消后找不到这条 work')
assert.notEqual(after.state, 'queued', '取消后仍是 queued')
console.log(`✅ 按 workId 取消：state=${after.state} · cancel 返回 ${JSON.stringify(canceled)?.slice(0, 60)}`)

console.log('\n队列 workId：2/2 通过')
