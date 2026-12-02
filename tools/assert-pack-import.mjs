// assert-pack-import.mjs — 门禁断言：编制包导入的校验层（src/host/pack.js）
//
// 守的是这条线：hive_team_import 报「工作流引用的 Bot 不存在」而整包导不进去。
// 根因是图校验用「系统现有 Bot」判存在性，而导入时包内 Bot 还没建。
// 这里用纯函数直接跑，不起宿主、不碰磁盘状态。
//
// 用法: node tools/assert-pack-import.mjs [包路径]
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { normalizePack, validatePackForImport } from '../src/host/pack.js'
import { normalizeDefinition, validateDefinition } from '../src/host/workflow.js'
import { parseYaml } from '../src/host/workflow-yaml.js'

const VERSION = '0.2.0'
const packPath = process.argv[2] ?? join(process.cwd(), 'packs', '电商', '001-商务+客服.hive-pack.json')

// 与 WorkflowRunner.validate(yaml, { skipBotCheck }) 等价的最小实现：
// 解析 → 归一化 → 建图校验（跳过 Bot 存在性，存在性由 pack.js 判）。
function validateWorkflow(yaml, options = {}) {
  let parsed
  try {
    parsed = parseYaml(yaml)
  } catch (error) {
    return { ok: false, errors: [`YAML 解析失败：${String(error?.message ?? error)}`] }
  }
  const { definition, errors } = normalizeDefinition(parsed)
  if (definition === undefined) return { ok: false, errors }
  const result = validateDefinition(definition, () => undefined, options)
  return { ok: result.ok && errors.length === 0, errors: [...errors, ...result.errors], definition }
}

function check(name, raw, { existing = [] } = {}) {
  const normalized = normalizePack(raw, VERSION)
  if (normalized.error !== undefined) return { name, ok: false, errors: [normalized.error] }
  const existingSet = new Set(existing)
  const result = validatePackForImport(normalized.pack, {
    version: VERSION,
    botExists: botName => existingSet.has(botName),
    validateWorkflow,
  })
  return { name, ...result }
}

const pack = JSON.parse(readFileSync(packPath, 'utf8'))
const cases = []
const failures = []

// ① 正样本：空宿主导入包内自带 Bot 的工作流 —— 必须 0 错（这正是修复前会红的一条）
{
  const r = check('空宿主导入（包内 Bot 满足引用）', pack)
  cases.push(r)
  if (r.errors.length > 0) failures.push(`正样本仍报错：${r.errors.join('；')}`)
}

// ② 反样本：工作流引用一个包外、系统里也没有的 Bot —— 必须报「引用了不存在的 Bot」
{
  const broken = JSON.parse(JSON.stringify(pack))
  const wf = (broken.workflows ?? []).find(entry => typeof entry.yaml === 'string')
  if (wf === undefined) {
    failures.push('包内没有工作流，无法构造反样本')
  } else {
    const firstBot = (broken.bots ?? [])[0]?.name
    const yaml = String(wf.yaml)
    const mutated = firstBot === undefined ? yaml : yaml.replace(new RegExp(`bot:\\s*${firstBot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`), 'bot: 这个Bot不存在')
    const r = check('引用包外 Bot 必须被拒', { ...broken, workflows: [{ name: wf.name, yaml: mutated }] })
    cases.push(r)
    const hit = r.errors.some(text => text.includes('引用了不存在的 Bot'))
    if (mutated === yaml) failures.push('反样本没改到 yaml（找不到 bot: 行）')
    else if (!hit) failures.push(`反样本没被拦住：${r.errors.join('；') || '（无错误）'}`)
  }
}

// ③ 反样本：包里某个 Bot 在系统中已存在 —— 必须报「已存在」
{
  const name = (pack.bots ?? [])[0]?.name
  if (typeof name !== 'string') {
    failures.push('包内没有 Bot，无法构造重名反样本')
  } else {
    const r = check('Bot 重名必须被拒', pack, { existing: [name] })
    cases.push(r)
    if (!r.errors.some(text => text.includes('已存在'))) failures.push(`重名反样本没被拦住：${r.errors.join('；') || '（无错误）'}`)
  }
}

// ④ 反样本：包要求更高版本 —— 必须拒绝导入（不静默降级）
{
  const high = JSON.parse(JSON.stringify(pack))
  high.pack.min_hivebot_version = '99.0.0'
  const r = check('高版本要求必须被拒', high)
  cases.push(r)
  if (!r.errors.some(text => text.includes('拒绝导入'))) failures.push('高版本反样本没被拦住')
}

console.log(`包: ${packPath}`)
console.log(`Bot ${pack.bots?.length ?? 0} / 群 ${pack.groups?.length ?? 0} / 工作流 ${pack.workflows?.length ?? 0} / 知识 ${pack.knowledge?.length ?? 0}\n`)
for (const item of cases) {
  const mark = item.errors.length === 0 ? '✅ 0 错' : `⛔ ${item.errors.length} 错：${item.errors.join('；')}`
  console.log(`  ${item.name} → ${mark}`)
}

if (failures.length > 0) {
  console.error(`\n❌ 断言失败 ${failures.length} 条：`)
  for (const text of failures) console.error('   - ' + text)
  process.exit(1)
}
console.log('\n✅ 导入校验层断言通过（包内 Bot 被正确算进「存在」）')
process.exit(0)
