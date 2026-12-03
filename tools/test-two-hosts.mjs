// 双宿主并发：两个真实进程抢同一份数据，后启动者必须只读。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'hive-2hosts-'))
const run = role => spawn(process.execPath, ['tools/host-sim.mjs', role, home], { stdio: 'inherit' })
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

try {
  const a = run('a')
  await sleep(900)
  const b = run('b')
  const [codeA, codeB] = await Promise.all([
    new Promise(resolve => a.on('exit', resolve)),
    new Promise(resolve => b.on('exit', resolve)),
  ])
  assert.equal(codeA, 0)
  assert.equal(codeB, 0)

  const resultA = JSON.parse(readFileSync(join(home, 'a.json'), 'utf8'))
  const resultB = JSON.parse(readFileSync(join(home, 'b.json'), 'utf8'))
  assert.equal(resultA.readOnly, false, 'A 应可写')
  assert.equal(resultB.readOnly, true, 'B 必须只读')

  const state = JSON.parse(readFileSync(join(home, 'hivebot', 'bots.json'), 'utf8'))
  const names = (state.bots ?? []).map(bot => bot.name)
  assert.deepEqual(names, ['甲'], `B 的写入不应落盘，实际 ${JSON.stringify(names)}`)
  console.log(`✅ A 可写 / B 只读（pid ${resultA.pid} 持锁，${resultB.pid} 被拒）`)
  console.log(`✅ B 的写入未落盘：bots=${JSON.stringify(names)}`)
  console.log('\n双宿主：2/2 通过')
} finally {
  rmSync(home, { recursive: true, force: true })
}
