// build-market-index.mjs — 扫 packs/ 生成 market/index.json（含 sha256 与字节数）
// 用法: node tools/build-market-index.mjs [--base-url https://example.com]
//
// 原则：
//   · 只有 status 为「验过可用」的包才进源（未验的不上架）
//   · 每个包必须带 bytes + sha256，学员下载后能校验
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'

const args = process.argv.slice(2)
const baseUrlArg = args.find(a => a.startsWith('--base-url='))
const baseUrl = baseUrlArg === undefined ? 'https://example.com/packs' : baseUrlArg.split('=')[1]

const root = process.cwd()
const packsRoot = join(root, 'packs')
const outFile = join(root, 'market', 'index.json')

/** 从 INDEX.md 读每个包的状态；读不到就标「未登记」 */
function readStatuses() {
  const map = new Map()
  const indexPath = join(packsRoot, 'INDEX.md')
  try {
    const text = readFileSync(indexPath, 'utf8')
    for (const line of text.split('\n')) {
      if (!line.startsWith('|')) continue
      const cells = line.split('|').map(c => c.trim())
      if (cells.length < 6) continue
      const packCell = cells[3] ?? ''
      const statusCell = cells[6] ?? ''
      const m = packCell.match(/`([^`]+)`/)
      if (m === null) continue
      map.set(m[1], statusCell)
    }
  } catch { /* 没有 INDEX 就全靠 status 判断 */ }
  return map
}

function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (name.endsWith('.hive-pack.json')) out.push(full)
  }
  return out
}

const statuses = readStatuses()
const packs = []
let skipped = 0

for (const file of walk(packsRoot)) {
  const buffer = readFileSync(file)
  const pack = JSON.parse(buffer.toString('utf8'))
  const rel = relative(packsRoot, file).replace(/\\/g, '/')
  const idMatch = rel.match(/(\d{3})-/)
  const id = idMatch === null ? '' : idMatch[1]
  const industry = rel.split('/')[0]
  const key = `${industry}/${pack.pack?.name ?? ''}`
  const status = statuses.get(key) ?? '未登记'

  if (!status.includes('验过可用')) { skipped += 1; continue }

  packs.push({
    id,
    name: pack.pack?.name ?? '',
    industry,
    pack_version: pack.pack?.version ?? 1,
    min_hivebot_version: pack.pack?.min_hivebot_version ?? '0.2.0',
    path: rel,
    url: `${baseUrl}/${rel}`,
    bytes: buffer.length,
    sha256: createHash('sha256').update(buffer).digest('hex'),
    botCount: Array.isArray(pack.bots) ? pack.bots.length : 0,
    groupCount: Array.isArray(pack.groups) ? pack.groups.length : 0,
    workflowCount: Array.isArray(pack.workflows) ? pack.workflows.length : 0,
    status,
  })
}

mkdirSync(join(root, 'market'), { recursive: true })
const index = {
  source: { name: 'Hive 编制包源', version: 1, updated_at: new Date().toISOString(), base_url: baseUrl },
  packs,
}
writeFileSync(outFile, JSON.stringify(index, null, 2), 'utf8')

console.log(`上架 ${packs.length} 个包，跳过 ${skipped} 个（状态不是「验过可用」）`)
for (const p of packs) console.log(`  ${p.id} ${p.name}  ${p.bytes} 字节  sha256=${p.sha256.slice(0, 12)}…`)
console.log(`已写入 ${outFile}`)
