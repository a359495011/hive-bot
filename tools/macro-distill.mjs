// macro-distill.mjs —— 蜂后宏观蒸馏：跨工蜂 / 跨行业的交叉分析
//
// 输入：一批通过闸门（check-feedback）的回流包
// 输出：
//   1) 《行业进化解构报告》 reports/行业进化解构-<period>.md
//   2) pack 更新候选 packs/_draft/<industry>-<scene>-knowledge.json（只有规则，confidence=draft）
//
// 铁律：产出只能是抽象方法论与话术结构；本脚本不做任何"把原文写进报告"的事——
//       它只读契约字段，输入里本来就没有原文（闸门已挡）。
//
// 用法: node tools/macro-distill.mjs --dir tools/samples/feedback [--period 2026-W49] [--out reports]

import { readFileSync, readdirSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validateFeedback } from './check-feedback.mjs'

const args = process.argv.slice(2)
const getArg = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 && args[index + 1] !== undefined ? args[index + 1] : fallback
}
const dir = getArg('--dir', 'tools/samples/feedback')
const period = getArg('--period', new Date().toISOString().slice(0, 10))
const outDir = getArg('--out', 'reports')

const OUTCOME_WEIGHT = { resolved: 3, handoff: 1, unresolved: 0 }

const files = readdirSync(dir).filter(name => name.endsWith('.json'))
if (files.length === 0) { console.error(`没有找到回流包：${dir}`); process.exit(2) }

const accepted = []
const rejected = []
for (const name of files) {
  const path = join(dir, name)
  let payload
  try { payload = JSON.parse(readFileSync(path, 'utf8')) } catch (error) { rejected.push({ name, errors: [`JSON 解析失败：${error.message}`] }); continue }
  const result = validateFeedback(payload)
  if (result.ok) accepted.push(payload)
  else rejected.push({ name, errors: result.errors })
}

console.log(`闸门：接收 ${accepted.length} 个包，拒收 ${rejected.length} 个`)
for (const r of rejected) console.log(`  ⛔ ${r.name}：${r.errors.slice(0, 3).join('；')}`)

// ── 聚类：(industry, scene, questionPattern) ──
const clusters = new Map()
for (const payload of accepted) {
  for (const record of payload.records) {
    const key = `${payload.industry}|${payload.scene}|${record.questionPattern}`
    const entry = clusters.get(key) ?? {
      industry: payload.industry,
      scene: payload.scene,
      questionPattern: record.questionPattern,
      strategies: new Map(),
      totalOccurrences: 0,
      workers: new Set(),
      handoffReasons: new Map(),
    }
    entry.workers.add(payload.sourceWorker)
    entry.totalOccurrences += record.occurrences
    const score = (OUTCOME_WEIGHT[record.outcome] ?? 0) * record.occurrences
    const current = entry.strategies.get(record.strategy) ?? { occurrences: 0, score: 0 }
    current.occurrences += record.occurrences
    current.score += score
    entry.strategies.set(record.strategy, current)
    if (record.outcome === 'handoff' && typeof record.handoffReason === 'string') {
      entry.handoffReasons.set(record.handoffReason, (entry.handoffReasons.get(record.handoffReason) ?? 0) + record.occurrences)
    }
    clusters.set(key, entry)
  }
}

const rows = [...clusters.values()]
  .map(entry => {
    const ranked = [...entry.strategies.entries()].sort((a, b) => b[1].score - a[1].score)
    return {
      ...entry,
      best: ranked[0]?.[0] ?? '',
      bestScore: ranked[0]?.[1]?.score ?? 0,
      second: ranked[1]?.[0] ?? '',
      workerCount: entry.workers.size,
      handoffTop: [...entry.handoffReasons.entries()].sort((a, b) => b[1] - a[1])[0],
    }
  })
  .sort((a, b) => b.totalOccurrences - a.totalOccurrences)

// ── 报告 ──
mkdirSync(outDir, { recursive: true })
const reportPath = join(outDir, `行业进化解构-${period}.md`)
const lines = [
  `# 行业进化解构报告（${period}）`,
  '',
  `> 数据来源：${accepted.length} 个通过闸门的回流包（拒收 ${rejected.length} 个）。`,
  '> 报告只含抽象结构，不含任何客户身份、商品、价格或对话原文。',
  '',
  '## 一、高频痛点 × 最佳应对',
  '',
  '| # | 行业 | 场景 | 问题骨架 | 出现次数 | 工蜂数 | 最佳应对 | 需转人工 |',
  '|---|---|---|---|---|---|---|---|',
  ...rows.map((r, i) => `| ${i + 1} | ${r.industry} | ${r.scene} | ${r.questionPattern} | ${r.totalOccurrences} | ${r.workerCount} | ${r.best} | ${r.handoffTop === undefined ? '—' : `${r.handoffTop[0]}（${r.handoffTop[1]}）`} |`),
  '',
  '## 二、可提炼的通用模板',
  '',
  ...rows.slice(0, 10).map((r, i) => `${i + 1}. **${r.scene} / ${r.questionPattern}** → ${r.best}`),
  '',
  '## 三、需要人工决策的点',
  '',
  ...(rows.filter(r => r.handoffTop !== undefined).slice(0, 10).map(r => `- ${r.scene} / ${r.questionPattern}：转人工主因「${r.handoffTop[0]}」——是否补进包里？`)),
  '',
  '## 四、边界声明',
  '',
  '- 本报告不含任何客户可识别信息；模板只能用「结构 + 判据」，不得回填具体商品/价格/店名。',
  '- 输出为 draft，需人工审批后才可进新版本编制包。',
]
writeFileSync(reportPath, lines.join('\n'), 'utf8')

// ── pack 更新候选（只有规则）──
const draftDir = join('packs', '_draft')
mkdirSync(draftDir, { recursive: true })
const rules = rows.map(r => ({
  industry: r.industry,
  scene: r.scene,
  owner: 'macro-distill',
  hookPattern: `${r.questionPattern} → ${r.best}`,
  derivedFrom: [`workers:${r.workerCount}`, `occurrences:${r.totalOccurrences}`],
  confidence: 'draft',
}))
const draftPath = join(draftDir, `知识候选-${period}.json`)
writeFileSync(draftPath, JSON.stringify({
  note: '蜂后宏观蒸馏产出：仅规则，confidence=draft，需人工评审后才可进编制包',
  period,
  sourcePacks: accepted.length,
  rules,
}, null, 2), 'utf8')

console.log(`\n报告：${reportPath}（${lines.length} 行）`)
console.log(`包候选：${draftPath}（${rules.length} 条规则）`)
console.log('\n前 5 个簇：')
for (const r of rows.slice(0, 5)) console.log(`  ${r.industry}/${r.scene}｜${r.questionPattern}｜出现 ${r.totalOccurrences}｜最佳：${r.best}`)

const ok = accepted.length >= 1 && rows.length >= 1 && rules.length === rows.length
process.exit(ok ? 0 : 1)
