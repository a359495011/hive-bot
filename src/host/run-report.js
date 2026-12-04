/**
 * 本次业务复盘报告：工作流一收尾就自动落一份 Markdown。
 *
 * 客户要的不是日志，是「这一单干了什么、哪里出了问题、沉淀了什么」。
 * 报告只写有证据的字段：
 *   - 成交额/利润：没有接入订单源就写 NOT_AVAILABLE，绝不编；
 *   - 知识沉淀：从知识库按 provenance.sourceRun 反查，没有就写 0 条；
 *   - 节点产出：只截前 300 字，避免把客户原文整段抄进报告。
 *
 * 位置：$DSH_HOME/hivebot/reports/run-<runId>.md
 *
 * @module @local/hive-bot/host/run-report
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { writeFileAtomic } from './atomic.js'
import { join } from 'node:path'

const STATE_TEXT = {
  succeeded: '成功',
  failed: '失败',
  canceled: '已取消',
  interrupted: '被打断',
  running: '进行中',
}

function fmtTime(ts) {
  if (typeof ts !== 'number' || ts <= 0) return '—'
  const d = new Date(ts)
  const pad = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function fmtDuration(ms) {
  if (typeof ms !== 'number' || ms < 0) return '—'
  if (ms < 1000) return `${ms} ms`
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} 秒`
  const min = Math.floor(ms / 60_000)
  const sec = Math.round((ms % 60_000) / 1000)
  return `${min} 分 ${sec} 秒`
}

function clip(text, limit = 300) {
  const value = typeof text === 'string' ? text.trim() : ''
  if (value === '') return ''
  return value.length > limit ? `${value.slice(0, limit)}…（已截断）` : value
}

/**
 * 渲染报告正文（纯函数，单测用）。
 * @param {object} run
 * @param {object[]} rules - 本次运行沉淀的规则
 * @param {number} [now]
 */
export function renderRunReport(run, rules = [], now = Date.now()) {
  const nodes = (run.order ?? Object.keys(run.nodes ?? {})).map(id => run.nodes[id]).filter(Boolean)
  const succeeded = nodes.filter(node => node.state === 'settled').length
  const failed = nodes.filter(node => node.state === 'failed').length
  const canceled = nodes.filter(node => node.state === 'canceled').length
  const skipped = nodes.filter(node => node.state === 'skipped').length
  const costCalls = nodes.reduce((sum, node) => sum + (Number(node.costCalls) || 0), 0)
  const endedAt = run.endedAt ?? now
  const duration = run.createdAt === undefined ? undefined : endedAt - run.createdAt

  const lines = []
  lines.push(`# 业务复盘报告 · ${run.name ?? '未命名工作流'}`)
  lines.push('')
  lines.push(`> 运行 ID：\`${run.id}\`　状态：**${STATE_TEXT[run.state] ?? run.state}**`)
  lines.push(`> 开始：${fmtTime(run.createdAt)}　结束：${fmtTime(run.endedAt)}　耗时：${fmtDuration(duration)}`)
  lines.push('')
  lines.push('## 一、这一单做成了什么')
  lines.push('')
  lines.push('| 指标 | 数值 |')
  lines.push('|---|---|')
  lines.push(`| 节点总数 | ${nodes.length} |`)
  lines.push(`| 完成 | ${succeeded} |`)
  lines.push(`| 失败 | ${failed} |`)
  lines.push(`| 跳过 | ${skipped} |`)
  lines.push(`| 取消 | ${canceled} |`)
  lines.push(`| 模型调用次数（按节点计） | ${costCalls} |`)
  lines.push(`| 知识沉淀 | ${rules.length} 条 |`)
  lines.push('')
  lines.push('## 二、经营数据')
  lines.push('')
  if (run.metrics !== null && typeof run.metrics === 'object') {
    lines.push(`- 成交额：${run.metrics.revenue ?? 'NOT_AVAILABLE'}`)
    lines.push(`- 利润：${run.metrics.profit ?? 'NOT_AVAILABLE'}`)
    lines.push(`- 订单数：${run.metrics.orders ?? 'NOT_AVAILABLE'}`)
  } else {
    lines.push('- 成交额 / 利润 / 订单数：**NOT_AVAILABLE**')
    lines.push('- 原因：本机未接入订单或收款数据源。报告不编造经营数字。')
  }
  lines.push('')
  lines.push('## 三、每个岗位做了什么')
  lines.push('')
  if (nodes.length === 0) {
    lines.push('（本次没有节点）')
  } else {
    lines.push('| 节点 | 岗位 | 状态 | 尝试 | 耗时 | 谁拍的板 |')
    lines.push('|---|---|---|---|---|---|')
    for (const node of nodes) {
      const spent = node.startedAt === undefined ? '—' : fmtDuration((node.endedAt ?? endedAt) - node.startedAt)
      lines.push(`| ${node.id}${node.type === 'approval' ? '（审批）' : ''} | ${node.bot ?? '人工'} | ${STATE_TEXT[node.state] ?? node.state} | ${node.attempts ?? 0} | ${spent} | ${typeof node.decidedBy === 'string' ? node.decidedBy : (node.decidedBy?.name ?? node.decidedBy?.id ?? '—')} |`)
    }
  }
  lines.push('')
  lines.push('## 四、产出摘要')
  lines.push('')
  const outputs = nodes.filter(node => typeof node.output === 'string' && node.output.trim() !== '')
  if (outputs.length === 0) {
    lines.push('（没有可展示的产出）')
  } else {
    for (const node of outputs) {
      lines.push(`### ${node.id}${node.bot === undefined ? '' : ` · ${node.bot}`}`)
      lines.push('')
      lines.push(clip(node.output))
      lines.push('')
    }
  }
  lines.push('## 五、踩了什么坑')
  lines.push('')
  const problems = nodes.filter(node => node.state === 'failed' || (node.error !== undefined && node.error !== ''))
  if (problems.length === 0) {
    lines.push('- 本次没有节点失败。')
  } else {
    for (const node of problems) {
      lines.push(`- \`${node.id}\`：${node.error ?? '未知错误'}`)
    }
  }
  if (run.error !== undefined && run.error !== '') lines.push(`- 整单：${run.error}`)
  lines.push('')
  lines.push('## 六、沉淀了什么知识')
  lines.push('')
  if (rules.length === 0) {
    lines.push('- 0 条。本次没有调用知识沉淀；下次同类任务仍从零开始。')
  } else {
    for (const rule of rules) {
      lines.push(`- [${rule.confidence ?? 'draft'}] ${rule.hookPattern ?? ''}（行业：${rule.industry ?? '—'}，场景：${rule.scene ?? '—'}）`)
    }
  }
  lines.push('')
  lines.push('## 七、下一步')
  lines.push('')
  const next = []
  if (failed > 0) next.push('先处理失败节点，再重跑；失败原因见第五节。')
  if (run.state === 'succeeded' && rules.length === 0) next.push('把本次有效的做法用「hive_knowledge_distill」沉淀成规则，下一单才省力。')
  if (nodes.some(node => node.state === 'awaiting')) next.push('有节点在等审批：到面板或对话里批准/驳回。')
  if (next.length === 0) next.push('本单已闭环，可按客户验收清单签收。')
  for (const item of next) lines.push(`- ${item}`)
  lines.push('')
  lines.push('---')
  lines.push('')
  lines.push(`报告生成时间：${fmtTime(now)}（本地时间）`)
  lines.push('')
  return lines.join('\n')
}

/**
 * 写报告。返回 {path, bytes}；写失败返回 {error}，不抛。
 * @param {{home:string, run:object, rules?:object[], now?:number}} input
 */
export function writeRunReport(input) {
  const { home, run } = input
  const rules = Array.isArray(input.rules) ? input.rules : []
  const now = input.now ?? Date.now()
  try {
    const dir = join(home, 'reports')
    mkdirSync(dir, { recursive: true })
    const safeId = String(run.id ?? 'unknown').replace(/[^a-zA-Z0-9._-]/g, '_')
    const path = join(dir, `run-${safeId}.md`)
    const markdown = renderRunReport(run, rules, now)
    writeFileAtomic(path, markdown)
    return { path, bytes: Buffer.byteLength(markdown, 'utf8') }
  } catch (error) {
    return { error: String(error instanceof Error ? error.message : error) }
  }
}
