/**
 * 工作流编排自测：只测纯函数 + 状态机，不依赖 DSH 宿主。
 *
 * 跑法：node tools/workflow-selftest.mjs
 * 覆盖：YAML 子集解析、定义规整、建图校验（成环/孤立/未知依赖）、拓扑序、
 *      运行推进（DAG 分支合并）、失败策略（abort / skip / retry）。
 */

import { parseYaml } from '../src/host/workflow-yaml.js'
import {
  normalizeDefinition,
  validateDefinition,
  topoOrder,
  WorkflowRunner,
  NodeState,
  RunState,
} from '../src/host/workflow.js'

let pass = 0
let fail = 0
const failures = []

function check(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected)
  if (ok) { pass += 1; return }
  fail += 1
  failures.push(`${name}\n  期望 ${JSON.stringify(expected)}\n  实际 ${JSON.stringify(actual)}`)
}

function ok(name, condition, detail) {
  if (condition) { pass += 1; return }
  fail += 1
  failures.push(`${name}${detail === undefined ? '' : `\n  ${detail}`}`)
}

// ---------------------------------------------------------------- YAML 解析

const SAMPLE = `
# 内容流水线
version: 0
name: "发布流水线"
on_fail: abort
max_retries: 2
nodes:
  - id: research
    bot: 研究员
    prompt: |
      先做资料收集。
      输出三条要点。
    priority: foreground
  - id: draft
    bot: 写手
    after: [research]
    prompt: 根据要点写一版初稿。
  - id: review
    bot: 审稿
    after: [draft]
    prompt: "逐条挑毛病，别客套 # 这不是注释"
`

const parsed = parseYaml(SAMPLE)
check('yaml.version', parsed.version, 0)
check('yaml.name', parsed.name, '发布流水线')
check('yaml.nodes.length', parsed.nodes.length, 3)
check('yaml.nodes[0].id', parsed.nodes[0].id, 'research')
check('yaml.nodes[0].prompt', parsed.nodes[0].prompt, '先做资料收集。\n输出三条要点。')
check('yaml.nodes[1].after', parsed.nodes[1].after, ['research'])
check('yaml.nodes[2].prompt', parsed.nodes[2].prompt, '逐条挑毛病，别客套 # 这不是注释')
check('yaml.nodes[0].priority', parsed.nodes[0].priority, 'foreground')

const folded = parseYaml('a: >\n  one\n  two\nb: 12\nc: true\nd: null\ne: [x, 2]')
check('yaml.fold', folded.a, 'one\ntwo')
check('yaml.number', folded.b, 12)
check('yaml.bool', folded.c, true)
check('yaml.null', folded.d, null)
check('yaml.inlineArray', folded.e, ['x', 2])

// ---------------------------------------------------------------- 定义规整

const normalized = normalizeDefinition(parsed)
check('normalize.errors', normalized.errors, [])
check('normalize.nodeCount', normalized.definition.nodes.length, 3)
check('normalize.maxRetries', normalized.definition.maxRetries, 2)

const bad = normalizeDefinition({ version: 3, nodes: [{ bot: 'x', prompt: 'hi' }], on_fail: 'explode' })
ok('normalize.rejectsBad', bad.errors.length >= 3, JSON.stringify(bad.errors))

// ---------------------------------------------------------------- 建图校验

const resolveBot = name => (['研究员', '写手', '审稿'].includes(name) ? { id: `bot-${name}`, name } : undefined)
const good = validateDefinition(normalized.definition, resolveBot)
check('validate.ok', good.ok, true)
check('validate.order', good.order, ['research', 'draft', 'review'])
check('validate.warnings', good.warnings, [])

const cyclic = validateDefinition(normalizeDefinition({
  nodes: [
    { id: 'a', bot: '研究员', prompt: 'p', after: ['b'] },
    { id: 'b', bot: '写手', prompt: 'p', after: ['a'] },
  ],
}).definition, resolveBot)
ok('validate.cycleRejected', cyclic.ok === false && /成环/.test(cyclic.errors.join('')), JSON.stringify(cyclic.errors))

const orphan = validateDefinition(normalizeDefinition({
  nodes: [
    { id: 'a', bot: '研究员', prompt: 'p' },
    { id: 'b', bot: '写手', prompt: 'p' },
  ],
}).definition, resolveBot)
ok('validate.orphanWarned', orphan.ok === true && orphan.warnings.length === 2, JSON.stringify(orphan.warnings))

const missing = validateDefinition(normalizeDefinition({
  nodes: [{ id: 'a', bot: '不存在', prompt: 'p', after: ['ghost'] }],
}).definition, resolveBot)
ok('validate.missingRejected', missing.ok === false && missing.errors.length === 2, JSON.stringify(missing.errors))

const { order } = topoOrder(normalizeDefinition({
  nodes: [
    { id: 'd', bot: '审稿', prompt: 'p', after: ['b', 'c'] },
    { id: 'b', bot: '写手', prompt: 'p', after: ['a'] },
    { id: 'c', bot: '写手', prompt: 'p', after: ['a'] },
    { id: 'a', bot: '研究员', prompt: 'p' },
  ],
}).definition.nodes)
check('topo.diamond', order.indexOf('a') < order.indexOf('b') && order.indexOf('b') < order.indexOf('d') && order.indexOf('c') < order.indexOf('d'), true)

// ---------------------------------------------------------------- 运行器状态机

function makeHarness() {
  const state = {
    bots: [],
    queue: [],
    history: [],
    orphans: [],
    workflows: { definitions: [], runs: [] },
  }
  const store = { state, load: () => state, save: () => {}, flush: () => {} }
  const tasks = []
  const queue = {
    keyOf: (messageId, botId) => `${messageId}:${botId}`,
    enqueue: (bot, input) => {
      const task = { key: `${input.messageId}:${bot.id}`, state: 'queued', noMerge: input.noMerge === true }
      tasks.push(task)
      state.queue.push(task)
      return { accepted: true, task }
    },
  }
  const botsByName = new Map()
  const bots = {
    find: name => botsByName.get(name),
    statusOf: () => 'cold',
  }
  for (const name of ['研究员', '写手', '审稿']) botsByName.set(name, { id: `bot-${name}`, name })
  const log = { info: () => {}, warn: () => {}, debug: () => {} }
  const runner = new WorkflowRunner(bots, queue, store, { tickMs: 600000 }, log)
  const settleAll = () => { for (const task of tasks) if (task.state !== 'failed') task.state = 'settled' }
  return { runner, tasks, settleAll, state }
}

const YAML_DAG = `
name: DAG
on_fail: abort
nodes:
  - id: a
    bot: 研究员
    prompt: 起个头
  - id: b
    bot: 写手
    prompt: 分支一
    after: [a]
  - id: c
    bot: 写手
    prompt: 分支二
    after: [a]
  - id: d
    bot: 审稿
    prompt: 收口
    after: [b, c]
`

{
  const h = makeHarness()
  const { runId } = h.runner.start({ yaml: YAML_DAG })
  const s0 = h.runner.status(runId)
  check('run.startsOnlyRoot', s0.nodes.filter(n => n.state === NodeState.RUNNING).map(n => n.id), ['a'])
  check('run.rootQueued', h.tasks.length, 1)

  // a 跑完 → b、c 同时就绪
  h.tasks[0].state = 'settled'
  h.runner.tick()
  const s1 = h.runner.status(runId)
  check('run.fanOut', s1.nodes.filter(n => n.state === NodeState.RUNNING).map(n => n.id).sort(), ['b', 'c'])

  // b 完成、c 未完成 → d 不能启动
  h.tasks[1].state = 'settled'
  h.runner.tick()
  check('run.joinWaitsAll', h.runner.status(runId).nodes.find(n => n.id === 'd').state, NodeState.PENDING)

  h.tasks[2].state = 'settled'
  h.runner.tick()
  check('run.joinStarted', h.runner.status(runId).nodes.find(n => n.id === 'd').state, NodeState.RUNNING)

  h.tasks[3].state = 'settled'
  h.runner.tick()
  const done = h.runner.status(runId)
  check('run.succeeded', done.state, RunState.SUCCEEDED)
  check('run.allSettled', done.nodes.every(n => n.state === NodeState.SETTLED), true)
  h.runner.dispose()
}

{
  // abort：a 失败 → 整轮 failed，其余 canceled
  const h = makeHarness()
  const { runId } = h.runner.start({ yaml: YAML_DAG })
  h.tasks[0].state = 'failed'
  h.tasks[0].error = 'stalled'
  h.runner.tick()
  const s = h.runner.status(runId)
  check('abort.runFailed', s.state, RunState.FAILED)
  check('abort.restCanceled', s.nodes.filter(n => n.id !== 'a').every(n => n.state === NodeState.CANCELED), true)
  h.runner.dispose()
}

{
  // skip：a 失败 → 下游 skipped，其它分支（如果存在）继续
  const h = makeHarness()
  const { runId } = h.runner.start({ yaml: `
name: SKIP
on_fail: skip
nodes:
  - id: a
    bot: 研究员
    prompt: 甲
  - id: b
    bot: 写手
    prompt: 乙
    after: [a]
` })
  h.tasks[0].state = 'failed'
  h.runner.tick()
  const s = h.runner.status(runId)
  check('skip.downstream', s.nodes.find(n => n.id === 'b').state, NodeState.SKIPPED)
  check('skip.runFailed', s.state, RunState.FAILED)
  h.runner.dispose()
}

{
  // retry：a 失败一次后重投成功
  const h = makeHarness()
  const { runId } = h.runner.start({ yaml: `
name: RETRY
on_fail: retry
max_retries: 2
nodes:
  - id: a
    bot: 研究员
    prompt: 甲
` })
  h.tasks[0].state = 'failed'
  h.runner.tick()
  check('retry.requeued', h.tasks.length, 2)
  check('retry.stillPendingOrRunning', ['pending', 'running'].includes(h.runner.status(runId).nodes[0].state), true)
  h.tasks[1].state = 'settled'
  h.runner.tick()
  const s = h.runner.status(runId)
  check('retry.settled', s.nodes[0].state, NodeState.SETTLED)
  check('retry.runSucceeded', s.state, RunState.SUCCEEDED)
  h.runner.dispose()
}

// ---------------------------------------------------------------- 结果

if (fail === 0) {
  console.log(`全部通过：${pass} 项`)
  process.exit(0)
} else {
  console.log(`通过 ${pass}，失败 ${fail}`)
  for (const entry of failures) console.log(`\n✗ ${entry}`)
  process.exit(1)
}
