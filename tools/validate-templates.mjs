// validate-templates.mjs — 校验 delivery/工作流模板 下的 YAML 模板
// 用法: node tools/validate-templates.mjs [--bots <bots.json>] [--out <json>]
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { parseYaml } from '../src/host/workflow-yaml.js'
import { normalizeDefinition, validateDefinition } from '../src/host/workflow.js'

const args = process.argv.slice(2)
const argOf = name => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const botsFile = argOf('--bots') ?? join(process.env.DSH_HOME ?? join(homedir(), '.dsh'), 'hivebot', 'bots.json')
const outFile = argOf('--out')
const dir = join(process.cwd(), 'delivery', '工作流模板')

if (!existsSync(botsFile)) {
  console.error(`找不到 bots.json：${botsFile}（用 --bots 指定）`)
  process.exit(2)
}
const state = JSON.parse(readFileSync(botsFile, 'utf8'))
const names = new Set((state.bots ?? []).map(bot => bot.name))
const resolveBot = name => (names.has(name) ? { name } : undefined)

const rows = []
for (const file of readdirSync(dir).filter(name => name.endsWith('.yml') || name.endsWith('.yaml')).sort()) {
  const text = readFileSync(join(dir, file), 'utf8')
  try {
    const parsed = parseYaml(text)
    const { definition, errors } = normalizeDefinition(parsed)
    if (definition === undefined) {
      rows.push({ file, ok: false, errors, warnings: [], order: [] })
      continue
    }
    const checked = validateDefinition(definition, resolveBot)
    rows.push({ file, ok: checked.ok && errors.length === 0, errors: [...errors, ...checked.errors], warnings: checked.warnings, order: checked.order, name: definition.name, nodeCount: definition.nodes.length })
  } catch (error) {
    rows.push({ file, ok: false, errors: [`YAML 解析失败：${String(error.message ?? error)}`], warnings: [], order: [] })
  }
}

const result = { checkedAt: new Date().toISOString(), botsFile, names: [...names].sort(), templates: rows, ok: rows.every(row => row.ok) }
const text = JSON.stringify(result, null, 2)
console.log(text)
if (outFile !== undefined) writeFileSync(outFile, text + '\n', 'utf8')
process.exit(result.ok ? 0 : 1)
