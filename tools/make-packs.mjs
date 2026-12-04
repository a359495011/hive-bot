// 把 packs/_skeleton/*.yaml 生成成真正的编制包，并登记到 market/index.json。
// 用法: node tools/make-packs.mjs
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { parseYaml } from '../src/host/workflow-yaml.js'
import { planFromSkeleton, instructionsFor, usableTools } from '../src/host/org.js'

const skeletonDir = 'packs/_skeleton'
const outDir = join('packs', '本地')
mkdirSync(outDir, { recursive: true })

const files = readdirSync(skeletonDir).filter(name => name.endsWith('.yaml'))
const entries = []
let seq = 0

for (const file of files) {
  seq += 1
  const doc = parseYaml(readFileSync(join(skeletonDir, file), 'utf8'))
  const title = String(doc.title ?? file.replace(/\.yaml$/, ''))
  const members = planFromSkeleton(doc)
  const bots = members.map(member => ({
    name: member.name,
    instructions: instructionsFor(member, title),
    tags: [title, member.slot],
    allowedTools: usableTools(),
  }))
  const packName = `${String(seq).padStart(3, '0')}-${title}`
  // 业务空位：骨架声明（doc.params）优先，其次从指令里的 {{占位}} 自动提取
  const placeholders = new Set(Array.isArray(doc.params) ? doc.params.map(item => String(item).trim()).filter(Boolean) : [])
  for (const bot of bots) {
    for (const match of String(bot.instructions).matchAll(/\{\{\s*([^}]+?)\s*\}\}/g)) {
      placeholders.add(match[1].trim())
    }
  }
  const packDoc = {
    pack: {
      version: 1,
      min_hivebot_version: '0.3.0',
      created_at: new Date().toISOString(),
      name: title,
      category: String(doc.id ?? 'general'),
      license: 'CC-BY-4.0',
      note: `由骨架 ${file} 生成：${members.length} 个岗位。业务参数由装机人自己填。可自由使用与修改，保留出处即可；不含任何代码。`,
    },
    bots,
    groups: [{ name: title, members: bots.map(bot => bot.name) }],
    workflows: [{
      name: `${title}·首单`,
      yaml: [
        'version: 0',
        `name: ${title}·首单`,
        'on_fail: abort',
        'nodes:',
        `  - id: plan`,
        `    bot: ${members[0].name}`,
        `    prompt: 把「{{目标}}」拆成可执行的排期，逐条给出负责人与交付物。`,
        `    write_set: [docs/plan.md]`,
        '    acceptance:',
        '      command: node tools/ci.mjs',
        '      expect: CI 全通过',
      ].join('\n'),
    }],
    knowledge: [],
    parameters: [...placeholders].map(name => ({ name, required: true, value: '', note: '装机人填写：属于业务，不预置' })),
  }
  const body = JSON.stringify(packDoc, null, 2)
  const target = join(outDir, `${packName}.hive-pack.json`)
  writeFileSync(target, body, 'utf8')
  const bytes = Buffer.byteLength(body)
  const sha256 = createHash('sha256').update(body).digest('hex')
  entries.push({
    id: String(seq).padStart(3, '0'),
    name: title,
    industry: String(doc.scene ?? '通用'),
    pack_version: 1,
    min_hivebot_version: '0.3.0',
    path: `本地/${packName}.hive-pack.json`,
    url: '',
    bytes,
    sha256,
    botCount: bots.length,
    groupCount: 1,
    workflowCount: 1,
    botNames: bots.map(bot => bot.name),
    groupNames: [title],
    workflowNames: [`${title}·首单`],
    status: '自测生成',
  })
  console.log(`✅ ${packName}  ${bytes} B  ${sha256.slice(0, 12)}`)
}

const index = {
  source: { name: 'Hive 编制包源', version: 1, updated_at: new Date().toISOString(), base_url: '' },
  packs: entries,
}
writeFileSync(join('market', 'index.json'), JSON.stringify(index, null, 2), 'utf8')
console.log(`\n市场登记 ${entries.length} 个包`)
