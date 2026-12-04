// 生成可公开分发的AI团队编制目录（微信/网盘直接发，不需要服务器）。
// 用法: node tools/make-pack-kit.mjs
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const index = JSON.parse(readFileSync('market/index.json', 'utf8'))
const packs = Array.isArray(index.packs) ? index.packs : []
if (packs.length === 0) {
  console.error('market/index.json 里没有包')
  process.exit(1)
}

const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
const out = join('dist', `AI团队编制-开放-L1-${stamp}`)
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

const rows = []
for (const pack of packs) {
  const rel = String(pack.path ?? '')
  const candidates = [join('packs', rel), join('packs', '本地', rel), join('packs', '本地', rel.replace(/^本地\//, ''))]
  const src = candidates.find(path => existsSync(path))
  if (src === undefined) {
    console.error(`包体不存在：${candidates[0]}`)
    continue
  }
  const name = `${pack.id}-${pack.name}.hive-pack.json`
  copyFileSync(src, join(out, name))
  const buffer = readFileSync(src)
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  rows.push({ name, bytes: buffer.length, sha256, pack })
}

// 规则手册：有就一起发（AI团队编制的「制度」部分）
const rulesDir = join('packs', 'rules')
const rules = existsSync(rulesDir)
  ? readdirSync(rulesDir).filter(name => name.endsWith('.md'))
  : []
for (const file of rules) copyFileSync(join(rulesDir, file), join(out, file))

const readme = `# HiveBot AI团队编制 · L1 通用包（免费）

> 这是「一个团队怎么分工」的说明书，不是软件。
> 装上 HiveBot 后导入即可用；不含任何代码，不含任何客户数据。

## 里面有什么

| 包 | 岗位 | 群 | 工作流 | 许可 |
|---|---|---|---|---|
${rows.map(r => `| ${r.pack.name} | ${r.pack.botCount ?? '-'} | ${r.pack.groupCount ?? '-'} | ${r.pack.workflowCount ?? '-'} | CC-BY-4.0 |`).join('\n')}

## 怎么用

1. 先装 HiveBot（按安装说明）
2. 打开 HiveBot → 顶部 🗂 → AI团队编制 → 安装
3. 或把本目录里的 \`.hive-pack.json\` 交给 DSH，让它导入

## 包里是什么

每个包包含：岗位名单、每个岗位的完整指令（身份/职责/输出/边界）、群结构、一条工作流。
**没有**代码、密钥、客户数据、聊天记录。

## 改与回传

- 许可 CC-BY-4.0：可自由使用、修改、商用，**保留出处即可**
- 改好了欢迎回传（把改后的文件发回），我们合并进骨架，下一版大家都能用
- 回传时请保留 \`pack.name\` 或注明「基于 xxx 修改」

## 校验

\`\`\`
${rows.map(r => `${r.sha256}  ${r.name}`).join('\n')}
\`\`\`
`

writeFileSync(join(out, 'README.md'), readme, 'utf8')

const manifest = {
  releasedAt: new Date().toISOString(),
  license: 'CC-BY-4.0',
  packs: rows.map(r => ({
    name: r.pack.name,
    file: r.name,
    bytes: r.bytes,
    sha256: r.sha256,
    bots: r.pack.botCount ?? null,
    groups: r.pack.groupCount ?? null,
    workflows: r.pack.workflowCount ?? null,
  })),
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8')

console.log(`✅ 开放包目录：${out}`)
for (const r of rows) console.log(`   ${r.name}  ${r.bytes} B  ${r.sha256.slice(0, 12)}`)

