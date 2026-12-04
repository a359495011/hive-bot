#!/usr/bin/env node
/**
 * 安装后自检：确认「装进去的就是仓库里这一版」。
 *
 * 用法：
 *   node tools/verify-install.mjs [--installed <dir>] [--port <port>]
 * 退出码：0 = 全过；1 = 有不一致。
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const args = process.argv.slice(2)
const argOf = (name, fallback) => {
  const index = args.indexOf(name)
  return index >= 0 ? args[index + 1] : fallback
}

const REPO = process.cwd()
const INSTALLED = argOf('--installed', 'C:/Users/Administrator/.dsh/profiles/desktop/node_modules/@local/hive-bot')
const PORT = argOf('--port', '')
const FILES = [
  'index.js', 'ui.html', 'home.html', 'workbench.html', 'client.js',
  'src/host/store.js', 'src/host/home-lock.js', 'src/host/memory.js',
  'src/host/groups.js', 'src/host/bots.js', 'src/host/turn-queue.js',
]
// 这些必须存在于安装包（防止 files 白名单漏登记）
const MUST_EXIST = [
  'assets/avatar-whale-final.png',
  'packs/_skeleton/文案组.yaml',
]

const sha = file => createHash('sha256')
  .update(readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))
  .digest('hex')
const failures = []

console.log(`仓库: ${REPO}\n安装: ${INSTALLED}\n`)
for (const rel of FILES) {
  const a = join(REPO, rel)
  const b = join(INSTALLED, rel)
  if (!existsSync(a)) { failures.push(`仓库缺文件：${rel}`); continue }
  if (!existsSync(b)) { failures.push(`安装目录缺文件：${rel}`); continue }
  const ha = sha(a)
  const hb = sha(b)
  if (ha === hb) {
    console.log(`✅ ${rel}  ${ha.slice(0, 12)}`)
  } else {
    failures.push(`${rel} 不一致：仓库 ${ha.slice(0, 12)} ≠ 安装 ${hb.slice(0, 12)}`)
    console.log(`❌ ${rel}  ${ha.slice(0, 12)} ≠ ${hb.slice(0, 12)}`)
  }
}

for (const rel of MUST_EXIST) {
  const b = join(INSTALLED, rel)
  if (existsSync(b)) console.log(`✅ 存在 ${rel}`)
  else failures.push(`安装包缺文件（检查 package.json files）：${rel}`)
}

if (PORT !== '') {
  const base = `http://127.0.0.1:${PORT}`
  try {
    const res = await fetch(`${base}/hive/status`)
    const json = await res.json()
    if (json.brand) console.log(`✅ /hive/status  brand=${json.brand} bots=${(json.bots ?? []).length}`)
    else failures.push('/hive/status 返回里没有 brand')
  } catch (error) {
    failures.push(`/hive/status 不可达：${String(error?.message ?? error)}`)
  }
  try {
    const res = await fetch(`${base}/hive/ui`)
    const text = await res.text()
    if (res.ok && text.includes('HiveBot')) console.log(`✅ /hive/ui  ${text.length} 字符`)
    else failures.push('/hive/ui 内容不对')
  } catch (error) {
    failures.push(`/hive/ui 不可达：${String(error?.message ?? error)}`)
  }
}

if (failures.length > 0) {
  console.error('\n自检失败：')
  for (const line of failures) console.error(`- ${line}`)
  process.exit(1)
}
console.log('\n自检通过：装进去的就是仓库里这一版。')
