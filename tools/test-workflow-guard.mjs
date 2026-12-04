// 终态幂等：审批不能把已结算的节点改回去；取消后不能再批。
// 不改产品代码，只证明现有前置判断是有效的。
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WorkflowRunner, NodeState, RunState } from '../src/host/workflow.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-wf-'))
const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
const persisted = { workflows: { definitions: [], runs: [] } }
const store = {
  file: join(dir, 'bots.json'),
  state: persisted,
  load: () => persisted,
  save: () => {},
}

// tick() 只用到这四个方法：find / awaitReply / enqueue / keyOf
const botsStub = {
  find: () => ({ id: 'b1', name: '甲' }),
  awaitReply: async () => ({ ok: false }),
}
const queueStub = {
  enqueue: () => ({ accepted: true, taskId: 't1' }),
  keyOf: () => 'k1',
}
const runner = new WorkflowRunner(botsStub, queueStub, store, {}, log)
runner.timer?.unref?.()

const putRun = (id, nodeState, runState = RunState.RUNNING) => {
  persisted.workflows.runs.length = 0
  persisted.workflows.runs.push({
    id,
    name: '测试单',
    state: runState,
    onFail: 'abort',
    order: ['n1'],
    createdAt: Date.now(),
    nodes: { n1: { id: 'n1', state: nodeState, bot: '甲', prompt: 'x' } },
  })
}

// 1) 已结算节点不能再批
putRun('r1', NodeState.SETTLED)
assert.throws(() => runner.approve('r1', 'n1', 'pass'), /待审批/)
console.log('✅ 已结算节点：再批被拒')

// 2) 批准一次后重复批准被拒，状态仍是 settled
putRun('r1', NodeState.AWAITING)
runner.approve('r1', 'n1', 'pass', '同意')
assert.equal(persisted.workflows.runs[0].nodes.n1.state, NodeState.SETTLED)
assert.throws(() => runner.approve('r1', 'n1', 'pass'), /待审批/)
assert.equal(persisted.workflows.runs[0].nodes.n1.state, NodeState.SETTLED)
console.log('✅ 重复批准被拒，状态仍是 settled')

// 3) 取消不存在的运行：抛错而不是静默
assert.throws(() => runner.cancel('nope'), /没有这次运行/)
console.log('✅ 取消不存在的运行：抛错')

// 4) 已取消的运行再批：要么抛错要么无副作用（两条都算合格，只要求状态不变）
putRun('r2', NodeState.CANCELED, RunState.CANCELED)
let threw = false
try { runner.approve('r2', 'n1', 'pass') } catch { threw = true }
const after = persisted.workflows.runs[0].nodes.n1.state
assert.equal(after, NodeState.CANCELED, '已取消的节点不能被改成别的状态')
console.log('✅ 已取消运行：审批不改变状态（抛错=' + threw + '）')

console.log('\n终态幂等：4/4 通过')
