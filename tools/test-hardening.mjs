// test-hardening.mjs — 出厂加固四项的离线验收
// 覆盖：工具越权拦截 + 审计落盘 / 20 个空任务 / 坏配置恢复 / 复盘报告
// 用法: node tools/test-hardening.mjs
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { evaluateToolCall, createToolGate } from '../src/host/tool-gate.js'
import { AuditLog } from '../src/host/audit.js'
import { ErrorCode } from '../src/host/errors.js'
import { BotStore } from '../src/host/store.js'
import { TurnQueue } from '../src/host/turn-queue.js'
import { WorkflowRunner } from '../src/host/workflow.js'
import { renderRunReport, writeRunReport } from '../src/host/run-report.js'

const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
const root = mkdtempSync(join(tmpdir(), 'hive-hardening-'))
const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok })
  console.log(`${ok ? '✅' : '❌'} ${name}${detail === '' ? '' : ' — ' + detail}`)
}

async function main() {
  // ── 1) 越权拦截 + 审计 ──────────────────────────────────────────
  console.log('\n=== 1) 越权拦截（模拟工蜂调用高危工具 hive_workflow_cancel）===')
  const home1 = join(root, 'home1')
  const audit = new AuditLog(join(home1, 'hivebot'))
  const botNoPerm = { id: 'bot-test-1', name: '越权测试', allowedTools: [] }
  const botPerm = { id: 'bot-test-2', name: '文案', allowedTools: ['hive_message'] }
  const canUse = (bot, tool) => Array.isArray(bot.allowedTools) && bot.allowedTools.includes(tool)

  const d1 = evaluateToolCall(botNoPerm, 'hive_workflow_cancel', canUse)
  const d2 = evaluateToolCall(botPerm, 'hive_workflow_cancel', canUse)
  const d3 = evaluateToolCall(undefined, 'hive_workflow_cancel', canUse)
  check('无白名单 Bot 调高危工具 → 拒绝', d1.allow === false && d1.reason.includes('hive_workflow_cancel'), d1.reason)
  check('拒绝码统一为 E_TOOL_DENIED', d1.code === ErrorCode.TOOL_DENIED, d1.code)
  check('有 hive_message 的 Bot 调高危工具 → 仍拒绝', d2.allow === false)
  check('非 Hive agent（主会话）→ 放行', d3.allow === true && d3.scope === 'non-hive')

  const gate = createToolGate({
    findByAgent: id => (id === botNoPerm.id ? botNoPerm : undefined),
    canUse,
  }, audit)
  let denied = false
  const ret = await gate(
    { agent: { id: botNoPerm.id }, name: 'hive_workflow_cancel' },
    async () => { denied = true; return 'next-called' },
  )
  check('pre-execute 钩子真实返回 deny', ret?.kind === 'deny', JSON.stringify(ret))
  check('deny 后没有继续执行 next()', denied === false)

  const deniedRows = audit.read({ kind: 'tool-deny' })
  check('审计文件有 tool-deny 记录', deniedRows.length === 1, `${audit.stats().bytes} bytes`)
  check('审计含 botId / 工具名 / code / 人话原因', deniedRows[0]?.botId === botNoPerm.id && deniedRows[0]?.tool === 'hive_workflow_cancel' && deniedRows[0]?.code === ErrorCode.TOOL_DENIED && String(deniedRows[0]?.message).includes('不在 allowedTools 内'))
  console.log('   审计原文：' + JSON.stringify(deniedRows[0]))

  // ── 2) 20 个空任务 + 20 个并发有效任务 ──────────────────────────
  console.log('\n=== 2) 异常压力：20 个空任务 / 20 个并发任务 ===')
  const home2 = join(root, 'home2')
  const store2 = new BotStore(home2)
  store2.load()
  const botsMock = {
    find: id => ({ id, name: id }),
    deliver: async () => ({ delivered: true }),
  }
  const queue = new TurnQueue(botsMock, store2, {
    maxPerBot: 50, quotaEvery: 2, mergeThreshold: 100, throttlePerMinute: 60,
    stalledMs: 600000, unreachableMs: 60000, agingMs: 15000,
  }, log)
  const bot = { id: 'bot-x', name: '压力测试' }
  const emptyResults = await Promise.all(
    Array.from({ length: 20 }, (_, i) => Promise.resolve(queue.enqueue(bot, { text: i % 2 === 0 ? '' : '   ', messageId: `empty-${i}` }))),
  )
  const allRejected = emptyResults.every(r => r.accepted === false && r.code === ErrorCode.EMPTY_TEXT)
  check('20 个空任务全部拒绝（不炸、不静默入队）', allRejected, JSON.stringify(emptyResults[0]))
  check('空任务后队列里没有残留', queue.counts().every(row => (row.pending ?? 0) === 0 && (row.inflight ?? 0) === 0), JSON.stringify(queue.counts()))

  const okResults = await Promise.all(
    Array.from({ length: 20 }, (_, i) => Promise.resolve(queue.enqueue(bot, { text: `任务 ${i}`, messageId: `ok-${i}` }))),
  )
  check('20 个并发有效任务全部受理', okResults.every(r => r.accepted === true), `accepted=${okResults.filter(r => r.accepted).length}/20`)
  const live = queue.counts().reduce((sum, row) => sum + (row.pending ?? 0) + (row.inflight ?? 0), 0)
  check('并发后队列仍有界（<= 20，无重复膨胀）', live > 0 && live <= 20, `live=${live}`)
  queue.dispose()

  // ── 3) 非法配置：不崩、留存、可回查 ─────────────────────────────
  console.log('\n=== 3) 非法配置：坏 JSON / 形状不对 ===')
  const home3 = join(root, 'home3')
  const file3 = join(home3, 'hivebot', 'bots.json')
  const store3 = new BotStore(home3)
  store3.load()
  writeFileSync(file3, '{ this is not json', 'utf8')
  let loadError = ''
  let state3
  const store3Loader = new BotStore(home3)
  try { state3 = store3Loader.load() } catch (error) { loadError = String(error) }
  const brokenFiles = readdirSync(join(home3, 'hivebot')).filter(name => name.startsWith('bots.json.broken-'))
  check('坏 JSON 不抛异常', loadError === '' && Array.isArray(state3?.bots), loadError)
  check('坏文件改名留存（不静默丢）', brokenFiles.length === 1, brokenFiles.join(','))
  check('加载结果标记 broken（供审计）', store3Loader.lastLoad.broken === true, JSON.stringify(store3Loader.lastLoad))
  const store3b = new BotStore(home3)
  store3b.load()
  check('坏文件读入后回到空态且可继续启动', store3b.state.bots.length === 0)

  const home4 = join(root, 'home4')
  mkdirSync(join(home4, 'hivebot'), { recursive: true })
  writeFileSync(join(home4, 'hivebot', 'bots.json'), '{"bots":"not-an-array"}', 'utf8')
  const store4 = new BotStore(home4)
  store4.load()
  check('形状不对（bots 非数组）不崩，标记 invalid', store4.lastLoad.invalid === true && store4.state.bots.length === 0, JSON.stringify(store4.lastLoad))

  // ── 4) 复盘报告：自动落盘、不编经营数字 ─────────────────────────
  console.log('\n=== 4) 业务复盘报告 ===')
  const home5 = join(root, 'home5')
  const run = {
    id: 'run-test-0001',
    name: '获客包·标准流程',
    state: 'failed',
    createdAt: Date.now() - 65000,
    endedAt: Date.now(),
    order: ['clean', 'draft', 'gate'],
    nodes: {
      clean: { id: 'clean', bot: '商务', state: 'settled', output: '清洗出 12 条候选线索，去掉 3 条重复。', attempts: 1, startedAt: Date.now() - 60000, endedAt: Date.now() - 50000, costCalls: 1, decidedBy: '商务' },
      draft: { id: 'draft', bot: '商务', state: 'failed', error: 'stalled: 超过 10 分钟没有进展', attempts: 2, startedAt: Date.now() - 49000, endedAt: Date.now() - 1000, costCalls: 2, decidedBy: '商务' },
      gate: { id: 'gate', type: 'approval', state: 'canceled', error: 'aborted-by: draft', attempts: 0 },
    },
    error: 'node-failed: draft',
  }
  const rules = [{
    id: 'rule-run-test-0001-1', confidence: 'draft', industry: '电商', scene: '达人触达',
    hookPattern: '先给匹配理由，再给一句可复制的话术', provenance: { sourceRun: 'run-test-0001', sourceNode: 'draft' },
  }]
  const written = writeRunReport({ home: home5, run, rules })
  const markdown = existsSync(written.path) ? readFileSync(written.path, 'utf8') : ''
  check('报告文件已生成', existsSync(written.path), `${written.bytes} bytes`)
  check('报告含节点失败原因', markdown.includes('stalled: 超过 10 分钟没有进展'))
  check('报告含知识沉淀', markdown.includes('先给匹配理由'))
  check('未接订单源时不编成交额', markdown.includes('NOT_AVAILABLE') && !markdown.includes('成交额：1'))
  check('报告有下一步', markdown.includes('## 七、下一步'))

  // 接线：WorkflowRunner.finalizeRun 会写 reportPath
  const home6 = join(root, 'home6')
  const store6 = new BotStore(home6)
  store6.load()
  const runner = new WorkflowRunner(botsMock, {}, store6, { tickMs: 100000 }, log)
  const run2 = { ...run, id: 'run-test-0002', reportPath: undefined }
  runner.finalizeRun(run2)
  check('WorkflowRunner 收尾自动写报告（reportPath）', typeof run2.reportPath === 'string' && existsSync(run2.reportPath), run2.reportPath)
  runner.dispose()

  // 纯渲染函数不依赖文件系统
  const rendered = renderRunReport(run, rules)
  check('renderRunReport 可独立调用', rendered.startsWith('# 业务复盘报告'))

  const failed = results.filter(item => item.ok !== true).length
  console.log(`\n结论：${results.length - failed}/${results.length} 项通过`)
  console.log(`证据目录：${root}`)
  return { failed, root }
}

main()
  .then(({ failed }) => {
    if (failed > 0) {
      console.log('\n❌ 有红项，保留证据目录供排查。')
      process.exit(1)
    }
    rmSync(root, { recursive: true, force: true })
    console.log('\n✅ 加固四项离线验收全绿。')
    process.exit(0)
  })
  .catch(error => {
    console.error('\n❌ 测试自身异常：', error)
    process.exit(2)
  })
