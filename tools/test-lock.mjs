// 写者租约的最小回归：只跑临时目录，不碰真实数据。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, statSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir, hostname } from 'node:os'
import { join } from 'node:path'
import { HomeLock } from '../src/host/home-lock.js'
import { BotStore } from '../src/host/store.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-lock-'))
let pass = 0
const ok = async (name, fn) => { await fn(); pass += 1; console.log(`✅ ${name}`) }
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

try {
  await ok('首个宿主能拿到锁', () => {
    const a = new HomeLock(dir)
    assert.equal(a.acquire(), true)
    assert.equal(a.readOnly, false)
    assert.ok(existsSync(join(dir, 'state.lock')))
    a.release()
  })

  await ok('第二个宿主抢不到 → 只读', () => {
    const a = new HomeLock(dir)
    assert.equal(a.acquire(), true)
    const b = new HomeLock(dir)
    assert.equal(b.acquire(), false)
    assert.equal(b.readOnly, true)
    assert.match(b.reason, /另一个宿主/)
    a.release()
    assert.equal(b.acquire(), true)
    b.release()
  })

  await ok('持锁者心跳只刷新自己的锁', () => {
    const a = new HomeLock(dir, { heartbeatMs: 20 })
    a.acquire()
    const before = JSON.parse(readFileSync(join(dir, 'state.lock'), 'utf8'))
    a.touch()
    const after = JSON.parse(readFileSync(join(dir, 'state.lock'), 'utf8'))
    assert.equal(before.token, after.token)
    a.release()
  })

  await ok('死进程留下的锁可被接管', () => {
    writeFileSync(join(dir, 'state.lock'), JSON.stringify({
      pid: 999999, host: hostname(), token: 'dead', since: new Date().toISOString(),
    }), 'utf8')
    const a = new HomeLock(dir)
    assert.equal(a.acquire(), true)
    a.release()
  })

  await ok('跨机的锁绝不抢占', () => {
    writeFileSync(join(dir, 'state.lock'), JSON.stringify({
      pid: 999998, host: 'other-host', token: 'remote', since: new Date().toISOString(),
    }), 'utf8')
    const a = new HomeLock(dir)
    assert.equal(a.acquire(), false)
    assert.equal(a.readOnly, true)
  })

  await ok('只读宿主不写 state', async () => {
    const d = mkdtempSync(join(tmpdir(), 'hive-store-'))
    const one = new BotStore(join(d, 'home'), join(d, 'home', 'hivebot'))
    const s1 = one.load()
    assert.equal(one.readOnly, false)
    one.save(s1)
    one.flush()
    const before = statSync(one.file).mtimeMs
    await sleep(20)
    const two = new BotStore(join(d, 'home'), join(d, 'home', 'hivebot'))
    two.load()
    assert.equal(two.readOnly, true)
    two.save({ ...s1, bots: [{ id: 'x' }] })
    two.flush()
    await sleep(200)
    assert.equal(statSync(one.file).mtimeMs, before)
    one.lock.release()
    two.lock.release()
    rmSync(d, { recursive: true, force: true })
  })

  console.log(`\n全部通过：${pass}/6`)
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败忽略 */ }
}
