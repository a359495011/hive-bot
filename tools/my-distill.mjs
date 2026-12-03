#!/usr/bin/env node
// my-distill.mjs —— 记忆手（DSH/总控）的自我蒸馏
//
// 三层蒸馏的第三层：工蜂炼客户经验、蜂后炼行业规律、**记忆手炼工作方法**。
// 这个工具不调用模型：提炼由我（agent）做，它只负责「存、查、废弃、晋升」，
// 保证规则有来源、旧规则可归档、检索只回有效的。
//
// 数据文件：docs/_memory/rules.json
//
// 用法：
//   node tools/my-distill.mjs add      --scope "工程纪律" --rule "改 schema 前先离线预演" [--evidence "x"]
//   node tools/my-distill.mjs distill  --scope "工程纪律" --rule "合并后的规则" --from id1,id2 [--note "为什么合并"]
//   node tools/my-distill.mjs list     [--scope s] [--all]
//   node tools/my-distill.mjs retrieve --scope s
//   node tools/my-distill.mjs promote  --id rule-self-xxx [--note "为什么升为 validated"]

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

const STORE = resolve('docs/_memory/rules.json')
const SCHEMA = 1

function load() {
  try {
    const parsed = JSON.parse(readFileSync(STORE, 'utf8'))
    if (parsed?.schemaVersion === SCHEMA && Array.isArray(parsed.rules)) return parsed
  } catch { /* 首次运行 */ }
  return { schemaVersion: SCHEMA, rules: [] }
}

function save(state) {
  mkdirSync(dirname(STORE), { recursive: true })
  writeFileSync(STORE, JSON.stringify(state, null, 2), 'utf8')
}

function args() {
  const out = { _: [] }
  const list = process.argv.slice(2)
  for (let i = 0; i < list.length; i += 1) {
    const token = list[i]
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = list[i + 1]
      if (next !== undefined && !next.startsWith('--')) { out[key] = next; i += 1 }
      else out[key] = true
    } else out._.push(token)
  }
  return out
}

function newId(state) {
  return `rule-self-${Date.now().toString(36)}-${state.rules.length + 1}`
}

const a = args()
const command = a._[0]
const state = load()
const active = () => state.rules.filter(r => r.supersededBy === undefined)

if (command === 'add') {
  if (typeof a.scope !== 'string' || typeof a.rule !== 'string') { console.error('add 需要 --scope 与 --rule'); process.exit(2) }
  const id = newId(state)
  state.rules.push({
    id, layer: 'self', scope: a.scope, rule: a.rule,
    evidence: typeof a.evidence === 'string' ? [a.evidence] : [],
    confidence: 'draft', createdAt: Date.now(),
  })
  save(state)
  console.log(`已记录 ${id}｜${a.scope}｜${a.rule}`)
} else if (command === 'distill') {
  if (typeof a.scope !== 'string' || typeof a.rule !== 'string') { console.error('distill 需要 --scope 与 --rule'); process.exit(2) }
  const fromIds = typeof a.from === 'string' ? a.from.split(',').map(s => s.trim()).filter(Boolean) : []
  const id = newId(state)
  state.rules.push({
    id, layer: 'self', scope: a.scope, rule: a.rule,
    evidence: fromIds.map(f => `supersedes:${f}`),
    confidence: 'draft', createdAt: Date.now(),
    note: typeof a.note === 'string' ? a.note : '',
  })
  const superseded = []
  for (const rid of fromIds) {
    const old = state.rules.find(r => r.id === rid)
    if (old === undefined || old.supersededBy !== undefined) continue
    old.supersededBy = id
    old.supersededAt = Date.now()
    superseded.push(rid)
  }
  save(state)
  console.log(`蒸馏完成 ${id}`)
  console.log(`  新规则：${a.rule}`)
  console.log(`  废弃 ${superseded.length} 条：${superseded.join(', ') || '（无）'}`)
  console.log(`  现存有效 ${active().length} 条`)
} else if (command === 'list') {
  const scope = typeof a.scope === 'string' ? a.scope : undefined
  const rows = (a.all ? state.rules : active()).filter(r => scope === undefined || r.scope === scope)
  console.log(`共 ${rows.length} 条${scope === undefined ? '' : `（scope=${scope}）`}${a.all ? '，含已废弃' : ''}`)
  for (const r of rows) {
    const mark = r.supersededBy === undefined ? (r.confidence === 'validated' ? '✅' : '·') : '⌫'
    console.log(`${mark} ${r.id}｜${r.scope}｜${r.rule}${r.supersededBy === undefined ? '' : `（已被 ${r.supersededBy} 取代）`}`)
  }
} else if (command === 'retrieve') {
  const scope = typeof a.scope === 'string' ? a.scope : ''
  const rows = active().filter(r => scope === '' || r.scope === scope)
  console.log(`检索 ${scope === '' ? '全部' : scope}：${rows.length} 条`)
  for (const r of rows) console.log(`- [${r.confidence}] ${r.rule}`)
} else if (command === 'promote') {
  if (typeof a.id !== 'string') { console.error('promote 需要 --id'); process.exit(2) }
  const rule = state.rules.find(r => r.id === a.id)
  if (rule === undefined) { console.error(`没有这条：${a.id}`); process.exit(1) }
  rule.confidence = 'validated'
  rule.promotedAt = Date.now()
  rule.promotedNote = typeof a.note === 'string' ? a.note : ''
  save(state)
  console.log(`已晋升 validated：${rule.id}｜${rule.rule}`)
} else {
  console.error('命令：add | distill | list | retrieve | promote')
  process.exit(2)
}
