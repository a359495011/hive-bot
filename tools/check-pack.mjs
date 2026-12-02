// check-pack.mjs — 离线验包：结构 / 引用 / 数据边界（第一关 + 第三关能自动的部分）
// 用法: node tools/check-pack.mjs <包路径>
import { readFileSync } from 'node:fs'

const file = process.argv[2]
if (file === undefined) { console.error('用法: node tools/check-pack.mjs <包路径>'); process.exit(2) }

const pack = JSON.parse(readFileSync(file, 'utf8'))
const fails = []
const notes = []

// ── 第一关：结构与引用 ──
if (pack.pack?.version === undefined) fails.push('缺 pack.version')
if (typeof pack.pack?.min_hivebot_version !== 'string') fails.push('缺 min_hivebot_version')
if (!Array.isArray(pack.bots) || pack.bots.length === 0) fails.push('没有 Bot')
if (!Array.isArray(pack.groups)) fails.push('缺 groups 数组')
if (!Array.isArray(pack.workflows)) fails.push('缺 workflows 数组')

const botNames = new Set((pack.bots ?? []).map(b => b.name))
for (const wf of pack.workflows ?? []) {
  if (typeof wf.yaml !== 'string' || wf.yaml.trim() === '') { fails.push(`工作流「${wf.name}」缺 yaml`); continue }
  // 粗查：yaml 里出现的 bot: xxx 是否都在包内
  for (const m of wf.yaml.matchAll(/^\s*bot:\s*(.+)$/gm)) {
    const name = m[1].trim()
    if (!botNames.has(name)) fails.push(`工作流「${wf.name}」引用包外 Bot：${name}`)
  }
}

// ── 第三关：数据边界 ──
const text = JSON.stringify(pack)
const forbidden = ['产品清单', '达人名单', '寄样记录', '成交数据', '库存', '佣金比例', '店铺信息', '底价']
for (const word of forbidden) {
  if (text.includes(word)) notes.push(`出现业务词「${word}」——需人工确认是占位符还是真数据`)
}
// 硬性：包里不能有这些键
for (const key of ['products', 'creators', 'samples', 'deals', 'orders', 'customers', 'assets']) {
  if (pack[key] !== undefined) fails.push(`包内出现业务数据字段：${key}`)
}
// knowledge 只能是 validated（导出侧已过滤，这里再确认）
for (const rule of pack.knowledge ?? []) {
  if (rule.confidence !== undefined && rule.confidence !== 'validated') {
    fails.push(`knowledge 含非 validated 规则：${rule.hookPattern}`)
  }
}
// 参数占位符是允许的
const paramCount = Object.keys(pack.parameters ?? {}).length
if (paramCount > 0) notes.push(`带 parameters 清单（${paramCount} 组），装机人填写——符合 D008`)

// ── 统计 ──
console.log(`包: ${pack.pack?.name}  v${pack.pack?.version}  min=${pack.pack?.min_hivebot_version}`)
console.log(`Bot ${pack.bots?.length ?? 0} / 群 ${pack.groups?.length ?? 0} / 工作流 ${pack.workflows?.length ?? 0} / 知识 ${pack.knowledge?.length ?? 0}`)
for (const n of notes) console.log(`  ⚠️  ${n}`)

if (fails.length > 0) {
  console.error(`\n❌ 离线验包失败 ${fails.length} 条：`)
  for (const f of fails) console.error('   - ' + f)
  process.exit(1)
}
console.log('\n✅ 第一关（结构/引用）与第三关（数据边界）通过')
console.log('   ⬜ 第二关（真导三项自检）仍需调 hive_team_import 实测')
process.exit(0)
