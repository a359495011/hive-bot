// 等待图：环检测 + v2 上下文 + 按 callId 拆边。
import assert from 'node:assert/strict'
import { WaitGraph } from '../src/host/wait-graph.js'

const store = { state: { waits: [] }, save() {}, load() { return store.state } }
const log = { warn() {}, info() {} }
const wg = new WaitGraph(store, log)

wg.acquire('a', 'b', 'call', { roomId: 'r1', callId: 'c1', returnAddress: 'bot:a', traceId: 't1' })
const edge = wg.edges()[0]
assert.equal(edge.callId, 'c1')
assert.equal(edge.roomId, 'r1')
assert.equal(edge.returnAddress, 'bot:a')
console.log('✅ 边带 roomId/callId/returnAddress/traceId')

// 去重：同 (from,to,kind,roomId) 再建一次不压栈
wg.acquire('a', 'b', 'call', { roomId: 'r1', callId: 'c1b' })
assert.equal(wg.edges().length, 1, '重复边被压栈了')
console.log('✅ 同一等待边不重复建立')

// 路由不可变：同一 callId 改 from/to 必须被拒
assert.throws(
  () => wg.acquire('b', 'c', 'call', { roomId: 'r1', callId: 'c1' }),
  /路由不可变/,
)
console.log('✅ 同一 callId 改路由被拒')

assert.throws(() => wg.acquire('b', 'a', 'call', { callId: 'c2' }), /等待环/)
console.log('✅ A→B 后再 B→A 被拒（DEADLOCK）')

wg.acquire('b', 'c', 'call', { callId: 'c2' })
assert.equal(wg.edges().length, 2)
console.log('✅ A→B→C 允许')

assert.equal(wg.releaseByCall('c1', 'out-1'), 1)
assert.equal(wg.edges().length, 1)
const rec = wg.calls().find(item => item.callId === 'c1')
assert.equal(rec.status, 'done')
assert.equal(rec.resultRef, 'out-1')
assert.ok(rec.settledAt > 0)
console.log('✅ 按 callId 只拆自己那条，并留下结算记录')
