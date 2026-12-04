// 锁必须互斥：第二个进程/实例抢不到；持有者释放后才能拿到；过期锁可被接管。
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HomeLock } from '../src/host/home-lock.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-lock-'))
const a = new HomeLock(dir)
assert.equal(a.acquire(), true, 'A 应抢到锁')

const b = new HomeLock(dir)
assert.equal(b.acquire(), false, 'B 在 A 持有时必须抢不到（互斥）')
assert.equal(b.readOnly, true)
console.log('✅ 第二实例抢不到锁（互斥成立）')

a.release()
assert.equal(b.acquire(), true, 'A 释放后 B 应拿到')
console.log('✅ 释放后可被接管')

b.release()
// 造一把过期锁：先正常持锁，再把文件时间改成很久以前（模拟持有者失联）
const d = new HomeLock(dir)
assert.equal(d.acquire(), true, '重新持锁')
const file = join(dir, 'state.lock')
const old = new Date('2000-01-01T00:00:00.000Z')
utimesSync(file, old, old)
const c = new HomeLock(dir, { staleMs: 10 })
assert.equal(c.acquire(), true, '过期锁应可被接管')
const now = JSON.parse(readFileSync(file, 'utf8'))
assert.equal(now.token, c.token, '锁文件应换成接管者的 token')
console.log('✅ 过期锁可被接管且 token 已替换')

console.log('\n锁互斥：3/3 通过')
