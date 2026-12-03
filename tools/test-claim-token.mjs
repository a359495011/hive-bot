// 认领凭据：claimToken + claimedRevision（护栏 5，乐观锁）
// 验收：并发认领只有一方成功；版本不符放弃认领；结算释放凭据。
import assert from 'node:assert/strict'
import { TurnQueue } from '../src/host/turn-queue.js'

/** 造一个队列实例；Bot 置 offline，避免 enqueue 顺手触发 pump。 */
function harness(hostId) {
  const state = { queue: [], orphans: [], history: [], throttle: {} }
  const store = { state, save() {}, load() { return state } }
  const bot = { id: 'bot-a', name: '甲', sessionId: 's-a' }
  const bots = {
    find: key => (key === 'bot-a' ? bot : undefined),
    list: () => [bot],
    statusOf: () => 'offline',
  }
  const log = { info() {}, warn() {} }
  const queue = new TurnQueue(bots, store, { hostId, claimLeaseMs: 60_000 }, log)
  return { queue, bot, state }
}

// 1) 第一次认领成功：凭据、版本、持有者全部落库
const a = harness('host-a')
a.queue.enqueue(a.bot, { text: '做一件事', messageId: 'm1' })
const task = a.state.queue[0]
assert.equal(task.claimState, undefined)
const first = a.queue.claim(task, { expectedRevision: 1 })
assert.equal(first.ok, true)
assert.equal(task.claimToken, first.token)
assert.equal(task.claimedRevision, 1)
assert.equal(task.claimOwner, 'host-a')
assert.equal(task.claimState, 'active')
console.log('✅ 认领成功：claimToken / claimedRevision / claimOwner 落库')

// 2) 并发认领：第二个持有者被拒，且不能覆盖第一个的凭据
const b = harness('host-b')
const second = b.queue.claim(task, { token: 't-b' })
assert.equal(second.ok, false)
assert.equal(second.reason, 'already-claimed')
assert.equal(task.claimToken, first.token)
assert.equal(task.claimOwner, 'host-a')
console.log('✅ 并发认领只有一方成功（第二个返回 already-claimed）')

// 3) 版本不符：按旧快照认领必须放弃，且不改任务
const c = harness('host-c')
c.queue.enqueue(c.bot, { text: '另一件事', messageId: 'm2' })
const stale = c.state.queue[0]
const mismatched = c.queue.claim(stale, { expectedRevision: 99 })
assert.equal(mismatched.ok, false)
assert.equal(mismatched.reason, 'revision-mismatch')
assert.equal(stale.claimState, undefined)
console.log('✅ 版本不符放弃认领（revision-mismatch）')

// 4) 租约过期：崩溃的持有者不能把任务永久锁死
task.claimedAt = Date.now() - 61_000
const takeover = b.queue.claim(task, { token: 't-b2' })
assert.equal(takeover.ok, true)
assert.equal(task.claimOwner, 'host-b')
assert.equal(task.claimToken, 't-b2')
console.log('✅ 租约过期可接管（原持有者崩溃不丢任务）')

// 5) claimNext：认领即迁移，claimedRevision 记认领前的版本
const d = harness('host-a')
d.queue.enqueue(d.bot, { text: '第三件事', messageId: 'm3' })
const live = d.state.queue[0]
const picked = d.queue.claimNext(d.bot)
assert.equal(picked, live)
assert.equal(live.state, 'inflight')
assert.equal(live.claimedRevision, 1)   // 认领前
assert.equal(live.revision, 2)          // 迁移到 inflight 后 +1
assert.equal(live.claimState, 'active')
console.log('✅ claimNext 认领即迁移，claimedRevision 记录认领前版本')

// 6) 结算：凭据释放为 settled，痕迹保留
d.queue.onPreStep(d.bot)                // inflight → delivered
d.queue.onStatus(d.bot, 'idle')         // delivered → settled
assert.equal(live.state, 'settled')
assert.equal(live.claimState, 'settled')
assert.ok(live.claimReleasedAt > 0)
console.log('✅ 结算释放凭据（claimState=settled，token 留痕）')

// 7) 重投：释放后换新凭据，旧 token 不复活
const e = harness('host-a')
e.queue.enqueue(e.bot, { text: '重试', messageId: 'm4' })
const retry = e.state.queue[0]
e.queue.claimNext(e.bot)
const oldToken = retry.claimToken
e.queue.transition(retry, 'queued')
e.queue.releaseClaim(retry, 'released')
assert.equal(retry.claimState, 'released')
const reclaimed = e.queue.claimNext(e.bot)
assert.equal(reclaimed, retry)
assert.equal(retry.claimState, 'active')
assert.notEqual(retry.claimToken, oldToken)
console.log('✅ 重投换新凭据（旧 token 不复活）')

console.log('\n认领凭据：7/7 通过')
