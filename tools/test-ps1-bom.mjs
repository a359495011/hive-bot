// 所有 .ps1 必须带 UTF-8 BOM：客户机默认 PowerShell 5.1，无 BOM 会把中文注释按 GBK 解码 → 语法解析失败。
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const dir = 'tools'
const files = readdirSync(dir).filter(name => name.endsWith('.ps1'))
assert.ok(files.length > 0, 'tools 下应有 .ps1')

const bad = []
for (const name of files) {
  const buf = readFileSync(join(dir, name))
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
  if (!hasBom) bad.push(name)
}
assert.deepEqual(bad, [], `以下脚本缺 UTF-8 BOM（5.1 会解析失败）：${bad.join(', ')}`)
console.log(`✅ ${files.length} 个 .ps1 均带 BOM`)

console.log('\nPS1 编码：1/1 通过')
