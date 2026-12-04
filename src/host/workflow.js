/**
 * 工作流编排：`.hive-workflow.yml` → 依赖图 → 按依赖就绪推进。
 *
 * 这是 Hive v0.2 的阶段 3，对标清单里我方唯一的完全空白项。
 *
 * 设计取舍（三条，先写死，免得后面反复讨论）：
 *   1. **图是节点级的，不是消息级的**。一个节点 = 一个 Bot 的一轮工作；
 *      节点之间的边是 `after` 依赖，不是消息流。消息流仍归 TurnQueue 管。
 *   2. **不自己投递**。节点就绪后只调 `queue.enqueue`，出队、单飞、优先级、
 *      节流、超时全部沿用队列那套已验证的语义。工作流只负责「什么时候派谁」。
 *   3. **失败判定只看队列层**。DSH 的一次回合没有「成功/失败」信号，
 *      我们能确定知道的失败只有 unreachable / stalled / discarded / 投递失败。
 *      所以节点的 `failed` 指的是「这条活没送达到 / 送达后没被消费」，
 *      不表示模型输出的内容不合格。这条写进文档，别让人误读。
 *
 * @module @local/hive-bot/host/workflow
 */

import { dirname } from 'node:path'
import { parseYaml } from './workflow-yaml.js'
import { writeRunReport } from './run-report.js'
import { evidenceForApproval, reviewApproval, Verdict } from './review.js'

/** 节点状态。 */
export const NodeState = {
  PENDING: 'pending',
  RUNNING: 'running',
  AWAITING: 'awaiting-approval',
  SETTLED: 'settled',
  FAILED: 'failed',
  SKIPPED: 'skipped',
  CANCELED: 'canceled',
}

/** 整个运行的状态。 */
export const RunState = {
  RUNNING: 'running',
  SUCCEEDED: 'succeeded',
  FAILED: 'failed',
  CANCELED: 'canceled',
  INTERRUPTED: 'interrupted',
}

/** 失败策略：中止 / 跳过下游 / 重试后再中止。 */
export const FAIL_POLICIES = ['abort', 'skip', 'retry']

const TERMINAL_NODE = new Set([NodeState.SETTLED, NodeState.FAILED, NodeState.SKIPPED, NodeState.CANCELED])
const TASK_FAILED = new Set(['failed', 'discarded', 'orphan'])

/** 运行记录最多留多少条，超了丢最老的（只影响查询，不影响落盘正确性）。 */
const MAX_RUNS = 50

function normalizePolicy(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === '') return fallback
  const policy = String(value).trim()
  return FAIL_POLICIES.includes(policy) ? policy : undefined
}

/**
 * 把解析出来的 YAML 对象规整成内部定义；顺带做字段级校验。
 * @param {unknown} raw - parseYaml 的结果
 * @returns {{definition: object, errors: string[]}}
 */
export function normalizeDefinition(raw) {
  const errors = []
  if (raw === undefined || raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    return { definition: undefined, errors: ['工作流文件是空的，或者顶层不是映射（key: value）'] }
  }

  const version = raw.version === undefined ? 0 : Number(raw.version)
  if (!Number.isFinite(version) || version !== 0) errors.push(`不支持的 version：${String(raw.version)}（当前只支持 0）`)

  const onFail = normalizePolicy(raw.on_fail ?? raw.onFail, 'abort')
  if (onFail === undefined) errors.push(`on_fail 只能是 ${FAIL_POLICIES.join(' / ')}，收到：${String(raw.on_fail ?? raw.onFail)}`)

  const rawRetries = raw.max_retries ?? raw.maxRetries
  const maxRetries = rawRetries === undefined ? 3 : Number(rawRetries)
  if (!Number.isFinite(maxRetries) || maxRetries < 0) errors.push(`max_retries 必须是非负数字，收到：${String(rawRetries)}`)

  const rawNodes = Array.isArray(raw.nodes) ? raw.nodes : []
  if (rawNodes.length === 0) errors.push('nodes 为空：至少需要一个节点')

  const nodes = []
  rawNodes.forEach((entry, index) => {
    const where = `第 ${index + 1} 个节点`
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      errors.push(`${where}不是映射（要写成 - id: xxx）`)
      return
    }
    const id = String(entry.id ?? '').trim()
    if (id === '') { errors.push(`${where}缺 id`); return }

    const bot = String(entry.bot ?? '').trim()
    const isApproval = (entry.type ?? 'task') === 'approval'
    if (bot === '' && !isApproval) errors.push(`节点 ${id} 缺 bot：要指定由哪个 Bot 执行`)

    const prompt = String(entry.prompt ?? entry.text ?? '').trim()
    if (prompt === '') errors.push(`节点 ${id} 缺 prompt：这一轮要让它做什么`)

    const rawAfter = entry.after
    let after = []
    if (rawAfter !== undefined && rawAfter !== null) {
      if (Array.isArray(rawAfter)) after = rawAfter.map(item => String(item).trim()).filter(Boolean)
      else if (typeof rawAfter === 'string') after = rawAfter.split(',').map(item => item.trim()).filter(Boolean)
      else errors.push(`节点 ${id} 的 after 要写成数组，例如 [a, b]`)
    }

    const rawType = entry.type ?? 'task'
    if (rawType !== 'task' && rawType !== 'approval') {
      errors.push(`节点 ${id} 的 type 只能是 task / approval，收到：${String(rawType)}`)
    }
    const nodePolicy = normalizePolicy(entry.on_fail ?? entry.onFail, undefined)
    if ((entry.on_fail ?? entry.onFail) !== undefined && nodePolicy === undefined) {
      errors.push(`节点 ${id} 的 on_fail 非法：${String(entry.on_fail ?? entry.onFail)}`)
    }

    const priority = entry.priority === undefined ? 'interactive' : String(entry.priority).trim()
    if (!['foreground', 'interactive', 'background'].includes(priority)) {
      errors.push(`节点 ${id} 的 priority 只能是 foreground / interactive / background`)
    }

    // 任务卡：写集（允许改哪些文件）与验收判据（跑什么、看到什么算过）
    let writeSet = []
    if (entry.write_set !== undefined || entry.writeSet !== undefined) {
      const rawWrite = entry.write_set ?? entry.writeSet
      if (!Array.isArray(rawWrite)) errors.push(`节点 ${id} 的 write_set 要写成数组，例如 [src/a.js]`)
      else writeSet = rawWrite.map(item => String(item).trim()).filter(Boolean)
    }
    let acceptance
    if (entry.acceptance !== undefined) {
      const rawAccept = entry.acceptance
      if (typeof rawAccept === 'string') {
        acceptance = { command: rawAccept.trim(), expect: '' }
      } else if (rawAccept !== null && typeof rawAccept === 'object') {
        const command = String(rawAccept.command ?? '').trim()
        const expect = String(rawAccept.expect ?? '').trim()
        if (command === '' || expect === '') errors.push(`节点 ${id} 的 acceptance 要同时写 command 与 expect`)
        acceptance = { command, expect }
      } else {
        errors.push(`节点 ${id} 的 acceptance 格式不对`)
      }
    }

    nodes.push({
      id,
      type: rawType,
      bot,
      prompt,
      priority,
      after,
      maxInputChars: Number(entry.max_input_chars ?? entry.maxInputChars ?? 8000),
      // 权责：谁有权对这个节点的结果拍板。审批节点默认 human-only
      decisionAuthority: String(entry.decision_authority ?? entry.decisionAuthority
        ?? (rawType === 'approval' ? 'human-only' : 'auto')),
      // 审批策略：预算门 / 合规门 / 例行（可自动批）
      ...entry.policy === undefined ? {} : { policy: String(entry.policy) },
      // 可选：本节点要注入哪些历史规则
      ...entry.knowledge === undefined ? {} : {
        knowledge: {
          industry: String(entry.knowledge.industry ?? ''),
          scene: String(entry.knowledge.scene ?? ''),
          limit: Number(entry.knowledge.limit ?? 3),
        },
      },
      approvalTimeoutMs: Number(entry.approval_timeout_ms ?? entry.approvalTimeoutMs ?? 12 * 3600 * 1000),
      ...nodePolicy === undefined ? {} : { onFail: nodePolicy },
      ...writeSet.length > 0 ? { writeSet } : {},
      ...acceptance === undefined ? {} : { acceptance },
    })
  })

  return {
    definition: {
      version: 0,
      name: String(raw.name ?? '未命名流程').trim() || '未命名流程',
      onFail: onFail ?? 'abort',
      maxRetries: Number.isFinite(maxRetries) ? Math.max(0, Math.floor(maxRetries)) : 3,
      nodes,
    },
    errors,
  }
}

/** 把标量写成 YAML 安全形式：普通字符裸写，含特殊字符时用双引号并转义。 */
function yamlScalar(value) {
  const text = String(value ?? '')
  if (text === '') return '""'
  const needsQuote = /^[\s]|[\s]$|[:#\[\]{}|>&*!,"'%@`]|\n/.test(text)
  if (!needsQuote) return text
  return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * 归一化定义 → YAML（纯函数）。
 * 编制包靠它把工作流带出去：不依赖"当初存的原始字符串"，
 * 老定义即便没存 yaml，也能被重新序列化出来。
 */
export function normalizedToYaml(definition) {
  const lines = []
  lines.push('version: 0')
  lines.push(`name: ${yamlScalar(definition.name)}`)
  lines.push(`on_fail: ${definition.onFail ?? 'abort'}`)
  if (Number.isFinite(definition.maxRetries)) lines.push(`max_retries: ${definition.maxRetries}`)
  lines.push('nodes:')
  for (const node of definition.nodes ?? []) {
    lines.push(`  - id: ${yamlScalar(node.id)}`)
    if (node.type !== undefined && node.type !== 'task') lines.push(`    type: ${node.type}`)
    if (node.bot !== undefined && node.bot !== '') lines.push(`    bot: ${yamlScalar(node.bot)}`)
    lines.push(`    priority: ${yamlScalar(node.priority ?? 'interactive')}`)
    if (Array.isArray(node.after) && node.after.length > 0) {
      lines.push(`    after: [${node.after.map(yamlScalar).join(', ')}]`)
    }
    if (node.onFail !== undefined) lines.push(`    on_fail: ${node.onFail}`)
    if (Number.isFinite(node.maxInputChars) && node.maxInputChars !== 8000) {
      lines.push(`    max_input_chars: ${node.maxInputChars}`)
    }
    const defaultAuthority = node.type === 'approval' ? 'human-only' : 'auto'
    if (node.decisionAuthority !== undefined && node.decisionAuthority !== defaultAuthority) {
      lines.push(`    decision_authority: ${yamlScalar(node.decisionAuthority)}`)
    }
    if (node.policy !== undefined) lines.push(`    policy: ${yamlScalar(node.policy)}`)
    if (node.knowledge !== undefined) {
      lines.push('    knowledge:')
      if (node.knowledge.industry) lines.push(`      industry: ${yamlScalar(node.knowledge.industry)}`)
      if (node.knowledge.scene) lines.push(`      scene: ${yamlScalar(node.knowledge.scene)}`)
      lines.push(`      limit: ${Number(node.knowledge.limit ?? 3)}`)
    }
    const prompt = String(node.prompt ?? '')
    if (prompt.includes('\n')) {
      lines.push('    prompt: |')
      for (const line of prompt.split('\n')) lines.push(`      ${line}`)
    } else {
      lines.push(`    prompt: ${yamlScalar(prompt)}`)
    }
  }
  return lines.join('\n') + '\n'
}

/** 依赖表：id -> 前置 id 列表。 */
export function buildDeps(nodes) {
  const deps = new Map()
  for (const node of nodes) deps.set(node.id, node.after.slice())
  return deps
}

/** 反向依赖：id -> 直接下游。 */
export function buildDependents(nodes) {
  const dependents = new Map(nodes.map(node => [node.id, []]))
  for (const node of nodes) {
    for (const dep of node.after) {
      if (dependents.has(dep)) dependents.get(dep).push(node.id)
    }
  }
  return dependents
}

/**
 * 拓扑序（Kahn）。有环时返回已排出的部分 + 剩下的节点。
 * @returns {{order: string[], cycleNodes: string[]}}
 */
export function topoOrder(nodes) {
  const deps = buildDeps(nodes)
  const dependents = buildDependents(nodes)
  const indeg = new Map(nodes.map(node => [node.id, deps.get(node.id).filter(dep => deps.has(dep)).length]))
  const queue = nodes.filter(node => indeg.get(node.id) === 0).map(node => node.id)
  const order = []
  while (queue.length > 0) {
    const id = queue.shift()
    order.push(id)
    for (const next of dependents.get(id) ?? []) {
      indeg.set(next, indeg.get(next) - 1)
      if (indeg.get(next) === 0) queue.push(next)
    }
  }
  const cycleNodes = nodes.filter(node => !order.includes(node.id)).map(node => node.id)
  return { order, cycleNodes }
}

/** 在剩下的成环节点里 DFS 出一条具体路径，报错时人能看懂。 */
export function findCyclePath(nodes, cycleNodes) {
  if (cycleNodes.length === 0) return []
  const pending = new Set(cycleNodes)
  const deps = buildDeps(nodes)
  const stack = []
  const visiting = new Set()

  const walk = id => {
    if (visiting.has(id)) {
      const start = stack.indexOf(id)
      return [...stack.slice(start), id]
    }
    if (!pending.has(id)) return undefined
    visiting.add(id)
    stack.push(id)
    for (const dep of deps.get(id) ?? []) {
      if (!pending.has(dep)) continue
      const found = walk(dep)
      if (found !== undefined) return found
    }
    stack.pop()
    visiting.delete(id)
    pending.delete(id)
    return undefined
  }

  for (const id of cycleNodes) {
    const path = walk(id)
    if (path !== undefined) return path
  }
  return []
}

/**
 * 建图校验：字段已由 normalize 查过，这里只查图本身。
 * @param {object} definition
 * @param {(name:string)=>object|undefined} [resolveBot]
 * @param {{skipBotCheck?:boolean}} [options] - skipBotCheck：导入层已自行核过「现有 + 包内」，这里不再查
 * @returns {{ok:boolean, errors:string[], warnings:string[], order:string[]}}
 */
export function validateDefinition(definition, resolveBot, options = {}) {
  const errors = []
  const warnings = []
  if (definition === undefined) return { ok: false, errors: ['定义为空'], warnings, order: [] }

  const nodes = definition.nodes
  const ids = new Set()
  for (const node of nodes) {
    if (ids.has(node.id)) errors.push(`节点 id 重复：${node.id}`)
    ids.add(node.id)
  }

  for (const node of nodes) {
    for (const dep of node.after) {
      if (dep === node.id) errors.push(`节点 ${node.id} 不能依赖自己`)
      else if (!ids.has(dep)) errors.push(`节点 ${node.id} 依赖了不存在的节点：${dep}`)
    }
    if (options.skipBotCheck !== true && node.type !== 'approval' && typeof resolveBot === 'function' && resolveBot(node.bot) === undefined) {
      errors.push(`节点 ${node.id} 指定的 Bot 不存在：${node.bot}`)
    }
  }

  if (errors.length === 0) {
    const { order, cycleNodes } = topoOrder(nodes)
    if (cycleNodes.length > 0) {
      const path = findCyclePath(nodes, cycleNodes)
      errors.push(`依赖成环：${path.length > 0 ? path.join(' → ') : cycleNodes.join('、')}`)
    } else {
      // 孤立：既没有前置、也没有下游，同时流程不止一个节点 —— 大概率是漏写 after
      const dependents = buildDependents(nodes)
      if (nodes.length > 1) {
        for (const node of nodes) {
          if (node.after.length === 0 && (dependents.get(node.id) ?? []).length === 0) {
            warnings.push(`节点 ${node.id} 与其它节点没有任何依赖关系（孤立节点）`)
          }
        }
      }
      const cycled = order.length === 0 ? [] : order
      return { ok: true, errors, warnings, order: cycled }
    }
  }

  return { ok: errors.length === 0, errors, warnings, order: [] }
}

/**
 * 工作流运行器：只管派谁、谁就绪、谁失败；投递与会话交给下游。
 */
/** 任务卡契约文案：写集 + 验收判据。没有就返回空串。 */
export function cardContract(node) {
  let extra = ''
  if (Array.isArray(node?.writeSet) && node.writeSet.length > 0) {
    extra += `\n\n【写集】只允许改这些文件：${node.writeSet.join('、')}；越界视为不合格。`
  }
  if (node?.acceptance !== undefined && node.acceptance.command !== '') {
    extra += `\n\n【验收判据】跑：${node.acceptance.command}\n看到（含）：${node.acceptance.expect}\n判据不满足就如实报未过，不许说完成。`
  }
  return extra
}

export class WorkflowRunner {
  /**
   * @param {import('./bots.js').BotManager} bots
   * @param {import('./turn-queue.js').TurnQueue} queue
   * @param {import('./store.js').BotStore} store
   * @param {object} options
   * @param {number} [options.tickMs] - 轮询间隔（毫秒），默认 2000
   * @param {ReturnType<import('@deepseek-ai/cordis').Context['logger']>} log
   */
  constructor(bots, queue, store, options, log) {
    this.bots = bots
    this.queue = queue
    this.store = store
    this.log = log
    this.tickMs = options?.tickMs ?? 2000
    this.knowledge = options?.knowledge
    this.audit = options?.audit
    // 报告落盘目录：$DSH_HOME/hivebot/reports（store.file = .../hivebot/bots.json）
    this.reportHome = options?.reportHome ?? dirname(store.file)
    this.runs = new Map()
    this.restore()
    this.timer = setInterval(() => this.tick(), this.tickMs)
    this.timer.unref?.()
  }

  state() {
    const state = this.store.state ?? this.store.load()
    state.workflows ??= { definitions: [], runs: [] }
    state.workflows.runs ??= []
    state.workflows.definitions ??= []
    return state
  }

  /** 重启：跑到一半的运行不能续（消息已 orphan），标 interrupted 留档。 */
  restore() {
    const state = this.state()
    for (const run of state.workflows.runs) {
      if (run.state !== RunState.RUNNING) continue
      run.state = RunState.INTERRUPTED
      run.error = 'orphan: 宿主在运行完成前退出'
      run.endedAt = Date.now()
      for (const node of Object.values(run.nodes)) {
        if (node.state === NodeState.PENDING || node.state === NodeState.RUNNING) {
          node.state = NodeState.CANCELED
          node.error = 'interrupted'
        }
      }
    }
    this.store.save(state)
  }

  /**
   * 只校验不运行：给「先让我看看能不能跑」用。
   * @param {string} yaml
   * @param {{skipBotCheck?:boolean}} [options] - 导入层用 skipBotCheck 跳过 Bot 存在性检查
   */
  validate(yaml, options = {}) {
    let parsed
    try {
      parsed = parseYaml(yaml)
    } catch (error) {
      return { ok: false, errors: [`YAML 解析失败：${String(error.message ?? error)}`], warnings: [], order: [] }
    }
    const { definition, errors } = normalizeDefinition(parsed)
    if (definition === undefined) return { ok: false, errors, warnings: [], order: [] }
    const result = validateDefinition(definition, name => this.bots.find(name), options)
    return { ok: result.ok && errors.length === 0, errors: [...errors, ...result.errors], warnings: result.warnings, order: result.order, definition }
  }

  /** 存一份定义（可选，运行也可以直接给 yaml）。 */
  save(yaml, options = {}) {
    const checked = this.validate(yaml, options)
    if (!checked.ok) throw new Error(`工作流不合法：${checked.errors.join('；')}`)
    const state = this.state()
    const definition = checked.definition
    const existing = state.workflows.definitions.find(entry => entry.name === definition.name)
    const entry = { ...definition, yaml, savedAt: Date.now() }
    if (existing === undefined) state.workflows.definitions.push(entry)
    else Object.assign(existing, entry)
    this.store.save(state)
    return { name: definition.name, nodeCount: definition.nodes.length, order: checked.order }
  }

  /** 列出已保存的定义。 */
  definitions() {
    return this.state().workflows.definitions.map(entry => ({
      name: entry.name,
      yaml: typeof entry.yaml === 'string' && entry.yaml !== '' ? entry.yaml : normalizedToYaml(entry),
      nodeCount: entry.nodes.length,
      onFail: entry.onFail,
    }))
  }

  /**
   * 启动一次运行。
   * @param {{yaml?:string, name?:string}} input
   */
  start(input = {}) {
    let definition
    if (typeof input.yaml === 'string' && input.yaml.trim() !== '') {
      const checked = this.validate(input.yaml)
      if (!checked.ok) throw new Error(`工作流不合法：${checked.errors.join('；')}`)
      definition = checked.definition
    } else if (typeof input.name === 'string') {
      const saved = this.state().workflows.definitions.find(entry => entry.name === input.name)
      if (saved === undefined) throw new Error(`没有这个已保存的工作流：${input.name}`)
      definition = saved
    } else {
      throw new Error('要么给 yaml，要么给已保存工作流的 name')
    }

    const run = {
      id: `run-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: definition.name,
      state: RunState.RUNNING,
      onFail: definition.onFail,
      maxRetries: definition.maxRetries,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      nodes: {},
      order: topoOrder(definition.nodes).order,
    }
    for (const node of definition.nodes) {
      run.nodes[node.id] = {
        id: node.id,
        type: node.type ?? 'task',
        bot: node.bot,
        prompt: node.prompt,
        priority: node.priority,
        after: node.after.slice(),
        maxInputChars: node.maxInputChars,
        approvalTimeoutMs: node.approvalTimeoutMs,
        ...node.knowledge === undefined ? {} : { knowledge: node.knowledge },
        decisionAuthority: node.decisionAuthority,
        ...node.policy === undefined ? {} : { policy: node.policy },
        ...node.onFail === undefined ? {} : { onFail: node.onFail },
        state: NodeState.PENDING,
        attempts: 0,
      }
    }

    const state = this.state()
    state.workflows.runs.push(run)
    if (state.workflows.runs.length > MAX_RUNS) {
      state.workflows.runs = state.workflows.runs.slice(-MAX_RUNS)
    }
    this.store.save(state)
    this.log.info('工作流启动：%s（%s，%d 个节点）', run.name, run.id, definition.nodes.length)
    this.tick()
    return { runId: run.id, name: run.name, nodeCount: definition.nodes.length }
  }

  /** 查询一次运行：每个节点的状态与对应队列任务状态。 */
  status(runId) {
    const run = this.runOf(runId)
    return {
      runId: run.id,
      name: run.name,
      state: run.state,
      onFail: run.onFail,
      createdAt: run.createdAt,
      endedAt: run.endedAt,
      error: run.error,
      nodes: run.order.map(id => {
        const node = run.nodes[id]
        return {
          id: node.id,
          bot: node.bot,
          state: node.state,
          priority: node.priority,
          after: node.after,
          taskState: node.taskState,
          attempts: node.attempts,
          error: node.error,
          startedAt: node.startedAt,
          endedAt: node.endedAt,
          decisionAuthority: node.decisionAuthority,
          ...node.policy === undefined ? {} : { policy: node.policy },
          ...node.decidedBy === undefined ? {} : { decidedBy: node.decidedBy },
          ...node.costCalls === undefined ? {} : { costCalls: node.costCalls },
          ...node.approvalDecision === undefined ? {} : { approvalDecision: node.approvalDecision },
        }
      }),
    }
  }

  /** 列运行摘要（最近的在前）。 */
  list(limit = 20) {
    return this.state().workflows.runs
      .slice(-limit)
      .reverse()
      .map(run => ({
        runId: run.id,
        name: run.name,
        state: run.state,
        createdAt: run.createdAt,
        endedAt: run.endedAt,
        nodeCount: Object.keys(run.nodes).length,
        failed: Object.values(run.nodes).filter(node => node.state === NodeState.FAILED).length,
      }))
  }

  runOf(runId) {
    const run = this.state().workflows.runs.find(entry => entry.id === runId)
    if (run === undefined) throw new Error(`没有这次运行：${runId}`)
    return run
  }

  /** 主动取消：只停派发，不杀已在跑的回合（DSH 打断不了回合）。 */
  cancel(runId, reason = 'canceled-by-user') {
    const run = this.runOf(runId)
    if (run.state !== RunState.RUNNING) return { runId: run.id, state: run.state }
    run.state = RunState.CANCELED
    run.error = reason
    run.endedAt = Date.now()
    for (const node of Object.values(run.nodes)) {
      if (TERMINAL_NODE.has(node.state)) continue
      node.state = NodeState.CANCELED
      node.error = reason
    }
    this.finalizeRun(run)
    this.store.save(this.state())
    return { runId: run.id, state: run.state }
  }

  /** 找一条任务：活队列 / 终态流水 / orphan 池，三处都查。 */
  findTask(key) {
    if (typeof key !== 'string') return undefined
    const state = this.state()
    const inQueue = state.queue?.find(task => task.key === key)
    if (inQueue !== undefined) return inQueue
    const inHistory = state.history?.filter(task => task.key === key)
    if (inHistory !== undefined && inHistory.length > 0) return inHistory[inHistory.length - 1]
    const inOrphans = state.orphans?.filter(task => task.key === key)
    if (inOrphans !== undefined && inOrphans.length > 0) return inOrphans[inOrphans.length - 1]
    return undefined
  }

  /** 一次心跳：回收终态 → 派发就绪 → 判定整轮是否收尾。 */
  /**
   * 主公审批：通过则继续，驳回则终止整单。
   * 只接受 awaiting-approval 状态的节点。
   */
  approve(runId, nodeId, decision, note, by = '主人') {
    const run = this.runOf(runId)
    if (run === undefined) throw new Error(`没有这次运行：${runId}`)
    const node = run.nodes[nodeId]
    if (node === undefined) throw new Error(`没有这个节点：${nodeId}`)
    if (node.state !== NodeState.AWAITING) throw new Error(`节点 ${nodeId} 当前不是待审批状态（${node.state}）`)

    node.approvalDecision = decision === 'pass' ? 'pass' : 'reject'
    node.approvalNote = note === undefined ? '' : String(note)
    // 审批三要素：谁、何时、为什么（note 即理由）
    node.approvalBy = String(by ?? '主人').slice(0, 40)
    node.approvalAt = Date.now()
    node.decidedBy = { kind: 'human', id: node.approvalBy, name: node.approvalBy }
    node.endedAt = Date.now()

    if (node.approvalDecision === 'pass') {
      node.state = NodeState.SETTLED
      node.output = `主公已批准${note === undefined ? '' : '：' + String(note)}`
      this.log.info('工作流审批通过：%s/%s', run.name, nodeId)
    } else {
      node.state = NodeState.FAILED
      node.error = `rejected-by-owner${note === undefined ? '' : '：' + String(note)}`
      // 与节点失败保持一致的语义：下游一律 canceled 并注明被谁连坐
      for (const other of Object.values(run.nodes)) {
        if (other.state !== NodeState.PENDING) continue
        other.state = NodeState.CANCELED
        other.error = `aborted-by: ${nodeId}`
        other.endedAt = Date.now()
      }
      run.state = RunState.FAILED
      run.endedAt = Date.now()
      this.log.warn('工作流被驳回：%s/%s（%s）', run.name, nodeId, node.approvalNote)
    }
    this.finalizeRun(run)
    this.store.save(this.state())
    this.tick()
    return { runId: run.id, nodeId, state: node.state, runState: run.state }
  }

  tick() {
    const state = this.state()
    let changed = false
    for (const run of state.workflows.runs) {
      if (run.state !== RunState.RUNNING) continue
      if (this.collect(run) === true) changed = true
      // 审批超时：挂了太久就终止，不无限占着上下文
      for (const node of Object.values(run.nodes)) {
        if (node.state !== NodeState.AWAITING) continue
        if (node.deadline === undefined || Date.now() < node.deadline) continue
        node.state = NodeState.FAILED
        node.error = 'approval-timeout'
        node.endedAt = Date.now()
        run.state = RunState.FAILED
        run.endedAt = Date.now()
        this.log.warn('审批超时，工作流终止：%s/%s', run.name, node.id)
        this.finalizeRun(run)
        changed = true
      }
      if (this.advance(run) === true) changed = true
      if (this.settleRun(run) === true) changed = true
      run.updatedAt = Date.now()
    }
    if (changed) this.store.save(state)
  }

  /** 回收已在队列里的节点任务。 */
  collect(run) {
    let changed = false
    for (const node of Object.values(run.nodes)) {
      if (node.state !== NodeState.RUNNING) continue
      const task = this.findTask(node.key)
      if (task === undefined) {
        // 任务从三处都消失了：历史被裁掉的情况，按「不知道」处理，不静默判成功。
        node.taskState = 'unknown'
        continue
      }
      node.taskState = task.state
      if (task.state === 'settled') {
        node.state = NodeState.SETTLED
        node.endedAt = Date.now()
        this.log.info('工作流节点完成：%s/%s', run.name, node.id)
        changed = true
      } else if (TASK_FAILED.has(task.state)) {
        this.failNode(run, node, task.error ?? task.state)
        changed = true
      }
    }
    return changed
  }

  /** 派发：所有前置都 settled 的 pending 节点。 */
  advance(run) {
    if (run.state !== RunState.RUNNING) return false
    let changed = false
    for (const id of run.order) {
      const node = run.nodes[id]
      if (node.state !== NodeState.PENDING) continue
      const ready = node.after.every(dep => run.nodes[dep]?.state === NodeState.SETTLED)
      if (!ready) continue
      if (this.startNode(run, node) === true) changed = true
    }
    return changed
  }

  /**
   * 渲染提示词：把 {{节点id}} 或 {{节点id 输出}} 替换成上游节点的输出。
   * 上游没输出时写明确错误，不静默留空——空白的 prompt 会让模型自由发挥。
   */
  renderPrompt(run, node) {
    const text = String(node.prompt ?? '').replace(
      /\{\{\s*([\w\u4e00-\u9fa5-]+)(?:\s*输出)?\s*\}\}/g,
      (match, depId) => {
        const dep = run.nodes[depId]
        if (dep === undefined) return `[错误：不存在节点 ${depId}]`
        if (typeof dep.output !== 'string' || dep.output === '') return `[错误：节点 ${depId} 尚无输出]`
        return dep.output
      },
    )
    // 历史规则注入：让第二单用上第一单沉淀的经验（L3 复利闭环）
    let composed = text
    if (node.knowledge !== undefined && this.knowledge !== undefined) {
      const rules = this.knowledge.retrieve(node.knowledge)
      if (rules.length > 0) {
        const lines = rules.map(rule => `- [${rule.confidence}] ${rule.hookPattern}（场景：${rule.scene}，负责：${rule.owner}）`)
        composed = text + "\n\n【历史规则参考】以下来自往期运行，可借鉴但不要照搬：\n" + lines.join("\n")
      } else {
        composed = text + "\n\n【历史规则参考】暂无相关历史规则，按你的判断来做。"
      }
    }
    // 任务卡契约：写集与验收判据必须进提示词，模型才知道边界和过门标准
    composed += cardContract(node)
    const limit = node.maxInputChars ?? 8000
    if (composed.length <= limit) return composed
    return composed.slice(0, limit) + `\n\n[已截断：原始 ${composed.length} 字，上限 ${limit}]`
  }

  /** 派一个节点：节点不入自己的执行器，只往队列里塞一条。 */
  startNode(run, node) {
    if (run.state !== RunState.RUNNING) return false

    // 审批节点：先自动复核；证据齐全且策略允许才自动过，否则照旧等人。
    if (node.type === 'approval') {
      const upstream = Object.values(run.nodes)
        .filter(other => Array.isArray(node.after) && node.after.includes(other.id))
        .map(other => String(other.output ?? ''))
      const evidence = evidenceForApproval({ node, botExists: true, upstreamOutputs: upstream })
      const review = reviewApproval(evidence)
      node.review = { at: Date.now(), ...review }
      this.audit?.write({
        kind: 'approval-review',
        code: review.verdict,
        message: `工作流 ${run.name}/${node.id}：${review.reason}`,
        hint: review.needsHuman ? '已转人工审批' : '证据齐全，已自动通过',
      })
      if (review.verdict === Verdict.ALLOWED) {
        node.approvalDecision = 'pass'
        node.approvalNote = `auto: ${review.reason}`
        node.approvalBy = 'auto-review'
        node.approvalAt = Date.now()
        node.decidedBy = { kind: 'rule', id: 'auto-review', name: '自动复核' }
        node.state = NodeState.SETTLED
        node.output = `自动复核通过：${review.reason}`
        this.log.info('工作流自动复核通过：%s/%s', run.name, node.id)
        return true
      }
      node.state = NodeState.AWAITING
      node.awaitingSince = Date.now()
      node.deadline = Date.now() + (node.approvalTimeoutMs ?? 12 * 3600 * 1000)
      this.log.info('工作流等待审批：%s/%s（%s）', run.name, node.id, review.reason)
      return true
    }

    const bot = this.bots.find(node.bot)
    if (bot === undefined) {
      this.failNode(run, node, `bot-not-found: ${node.bot}`)
      return true
    }
    node.attempts += 1
    const messageId = `wf-${run.id}-${node.id}-${node.attempts}`
    node.messageId = messageId
    node.key = this.queue.keyOf(messageId, bot.id)
    const rendered = this.renderPrompt(run, node)
    const result = this.queue.enqueue(bot, {
      text: rendered,
      messageId,
      traceId: `trace-${run.id}`,
      priority: node.priority,
      noMerge: true,
      workflowRunId: run.id,
      workflowNodeId: node.id,
    })

    if (result.accepted === true || result.reason === 'duplicate') {
      node.state = NodeState.RUNNING
      node.startedAt = Date.now()
      node.taskState = 'queued'
      node.decidedBy = { kind: 'bot', id: bot.id, name: bot.name }   // 谁签的字：结构化（兼容旧字符串）
      node.costCalls = (node.costCalls ?? 0) + 1   // 成本归因：按节点计一次模型调用
      delete node.error
      // 捕获这个回合的输出，供下游 {{节点id}} 使用
      void this.bots.awaitReply(bot.sessionId, node.key).then(reply => {
        if (typeof reply !== 'string' || reply === '') return
        node.output = reply.length > 4000 ? reply.slice(0, 4000) + '\n[输出已截断]' : reply
      }).catch(() => { /* 拿不到输出不阻塞流程 */ })
      this.log.info('工作流派发：%s/%s → %s（%s）', run.name, node.id, bot.name, node.priority)
      return true
    }
    // 队列满：留在 pending，下一轮再试（不是失败，别误判）
    node.attempts -= 1
    node.taskState = result.reason
    return false
  }

  /** 节点失败：先看要不要重试，再按策略中止或跳过下游。 */
  failNode(run, node, error) {
    node.error = String(error ?? 'unknown')
    const policy = node.onFail ?? run.onFail
    node.taskState = 'failed'

    if (policy === 'retry' && node.attempts < run.maxRetries) {
      node.state = NodeState.PENDING
      this.log.warn('工作流节点失败，重试 %d/%d：%s/%s（%s）', node.attempts, run.maxRetries, run.name, node.id, node.error)
      return
    }

    node.state = NodeState.FAILED
    node.endedAt = Date.now()
    this.log.warn('工作流节点失败：%s/%s（%s，策略 %s）', run.name, node.id, node.error, policy)

    if (policy === 'skip') this.skipDownstream(run, node.id)
    else this.abortRun(run, node)
  }

  /** skip：只把「直接或间接依赖它」的 pending 节点标 skipped，别的分支照跑。 */
  skipDownstream(run, failedId) {
    const dependents = buildDependents(Object.values(run.nodes))
    const stack = [failedId]
    const seen = new Set()
    while (stack.length > 0) {
      const id = stack.pop()
      for (const next of dependents.get(id) ?? []) {
        if (seen.has(next)) continue
        seen.add(next)
        const node = run.nodes[next]
        if (node !== undefined && node.state === NodeState.PENDING) {
          node.state = NodeState.SKIPPED
          node.error = `upstream-failed: ${failedId}`
          node.endedAt = Date.now()
        }
        stack.push(next)
      }
    }
  }

  /** abort：整轮失败，未开始的节点全部 canceled。 */
  abortRun(run, node) {
    if (run.state !== RunState.RUNNING) return
    run.state = RunState.FAILED
    run.error = `node-failed: ${node.id}`
    run.endedAt = Date.now()
    for (const other of Object.values(run.nodes)) {
      if (TERMINAL_NODE.has(other.state)) continue
      other.state = NodeState.CANCELED
      other.error = `aborted-by: ${node.id}`
    }
    this.finalizeRun(run)
  }

  /** 所有节点都到终态 → 整轮收尾。 */
  settleRun(run) {
    if (run.state !== RunState.RUNNING) return false
    const nodes = Object.values(run.nodes)
    if (nodes.some(node => !TERMINAL_NODE.has(node.state))) return false
    const failed = nodes.filter(node => node.state === NodeState.FAILED)
    // canceled 绝不能算成功：被中止/被打断的节点属于「没干活」，不是「干完了」
    const canceled = nodes.filter(node => node.state === NodeState.CANCELED)
    run.state = failed.length > 0 || canceled.length > 0 ? RunState.FAILED : RunState.SUCCEEDED
    run.endedAt = Date.now()
    if (failed.length > 0) run.error = `failed-nodes: ${failed.map(node => node.id).join(', ')}`
    else if (canceled.length > 0) run.error = `canceled-nodes: ${canceled.map(node => node.id).join(', ')}`
    this.log.info('工作流收尾：%s（%s）', run.name, run.state)
    this.finalizeRun(run)
    return true
  }

  /**
   * 一单到终态就落一份复盘报告。只写一次（reportPath 存在就跳过）。
   * 报告失败不影响流程——报告是交付物，不是业务本身。
   */
  finalizeRun(run) {
    if (run === undefined || run.state === RunState.RUNNING) return
    if (typeof run.reportPath === 'string' && run.reportPath !== '') return
    try {
      const allRules = typeof this.knowledge?.list === 'function' ? this.knowledge.list(500) : []
      const rules = allRules.filter(rule => rule?.provenance?.sourceRun === run.id)
      const result = writeRunReport({ home: this.reportHome, run, rules })
      if (typeof result.path === 'string') {
        run.reportPath = result.path
        this.log.info('复盘报告已生成：%s', result.path)
      } else {
        this.log.warn('复盘报告生成失败（不影响流程）：%s', result.error)
      }
    } catch (error) {
      this.log.warn('复盘报告生成异常（不影响流程）：%s', String(error?.message ?? error))
    }
  }

  dispose() {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.store.flush()
  }
}
