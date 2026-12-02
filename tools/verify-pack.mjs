// verify-pack.mjs — 校验编制包完整性（sha256 + 字节数）
// 用法:
//   node tools/verify-pack.mjs <包路径>                       自算并打印 sha256/bytes
//   node tools/verify-pack.mjs <包路径> --expect <sha256> <bytes>   比对，不一致 exit 1
//   node tools/verify-pack.mjs --index market/index.json      按索引逐个校验本地包
import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'

const args = process.argv.slice(2)

function digest(file) {
  const buffer = readFileSync(file)
  return { bytes: buffer.length, sha256: createHash('sha256').update(buffer).digest('hex') }
}

// 模式一：按索引批量校验
if (args[0] === '--index') {
  const indexPath = args[1]
  if (!existsSync(indexPath)) { console.error(`找不到索引：${indexPath}`); process.exit(2) }
  const index = JSON.parse(readFileSync(indexPath, 'utf8'))
  if (index.packs.length === 0) { console.log('索引里没有包，无需校验'); process.exit(0) }
  let bad = 0
  for (const pack of index.packs) {
    const local = resolve('packs', pack.path)
    if (!existsSync(local)) { console.error(`❌ 缺文件：${pack.path}`); bad += 1; continue }
    const d = digest(local)
    if (d.bytes !== pack.bytes || d.sha256 !== pack.sha256) {
      console.error(`❌ ${pack.name} 校验失败`)
      console.error(`   期望 ${pack.bytes} 字节 / ${pack.sha256.slice(0, 16)}…`)
      console.error(`   实际 ${d.bytes} 字节 / ${d.sha256.slice(0, 16)}…`)
      bad += 1
    } else {
      console.log(`✅ ${pack.name}  一致`)
    }
  }
  process.exit(bad === 0 ? 0 : 1)
}

// 模式二/三：单文件
const file = args[0]
if (file === undefined) {
  console.error('用法: node tools/verify-pack.mjs <包路径> [--expect <sha256> <bytes>] | --index <index.json>')
  process.exit(2)
}
if (!existsSync(file)) { console.error(`找不到文件：${file}`); process.exit(2) }

const d = digest(file)
console.log(`文件:   ${file}`)
console.log(`字节数: ${d.bytes}`)
console.log(`sha256: ${d.sha256}`)

if (args[1] === '--expect') {
  const expectSha = args[2]
  const expectBytes = Number(args[3])
  const shaOk = d.sha256 === expectSha
  const bytesOk = Number.isFinite(expectBytes) ? d.bytes === expectBytes : true
  if (!shaOk || !bytesOk) {
    console.error('❌ 校验失败：文件与期望不一致（可能下载损坏或被篡改）')
    if (!shaOk) console.error(`   sha256 期望 ${expectSha}`)
    if (!bytesOk) console.error(`   字节数 期望 ${expectBytes}，实际 ${d.bytes}`)
    process.exit(1)
  }
  console.log('✅ 校验通过')
}
process.exit(0)
