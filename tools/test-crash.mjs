// 崩溃恢复：写入中途 SIGKILL，重启后 bots.json 必须仍是合法 JSON。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, existsSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotStore } from '../src/host/store.js'

const home = mkdtempSync(join(tmpdir(), 'hive-crash-'))
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
let child

try {
  child = spawn(process.execPath, ['tools/crash-writer.mjs', home], { stdio: 'inherit' })
  await sleep(400)
  child.kill('SIGKILL')
  await new Promise(resolve => child.on('exit', resolve))

  const store = new BotStore(home, join(home, 'hivebot'))
  const state = store.load()   // 不得抛错
  assert.ok(Array.isArray(state.bots), '重启后 bots 不是数组')
  const dir = join(home, 'hivebot')
  const broken = existsSync(dir) ? readdirSync(dir).filter(name => name.includes('.broken-')) : []
  assert.equal(broken.length, 0, `不该产生 broken 文件：${broken.join(',')}`)
  const raw = readFileSync(join(dir, 'bots.json'), 'utf8')
  const parsed = JSON.parse(raw)   // 必须是合法 JSON
  assert.ok(Array.isArray(parsed.bots))
  console.log(`✅ 强杀后重启：bots.json 合法（${raw.length} B，${parsed.bots.length} 个 Bot）`)
  console.log(`✅ 无 broken 文件：${broken.length}`)
  console.log('\n崩溃恢复：2/2 通过')
} finally {
  if (child && child.exitCode === null) child.kill('SIGKILL')
  rmSync(home, { recursive: true, force: true })
}
