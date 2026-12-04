/**
 * 写者租约：同一份 Hive 数据在任意时刻只允许一个宿主写。
 *
 * 与 ds-bot 的取舍不同（它锁失败时 fail-open 仍可写），我们选择 fail-closed：
 * 抢不到锁就只读，绝不冒险覆盖另一个宿主的数据。
 *
 * 锁文件：<hiveHome>/state.lock
 *   { pid, host, token, since }
 * 心跳 15s，过期 60s；同机可判活，跨机一律按“活”处理，绝不抢占。
 *
 * @module @local/hive-bot/host/home-lock
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, statSync, unlinkSync } from 'node:fs'
import { writeFileAtomic, createExclusive } from './atomic.js'
import { dirname, join } from 'node:path'
import { hostname } from 'node:os'
import { randomBytes } from 'node:crypto'

export const HEARTBEAT_MS = 15_000
export const STALE_MS = 60_000

// 进程内共享：同一 hiveHome 只保留一把锁，多个 Store 共用（引用计数）。
// 跨进程仍然靠 O_EXCL 互斥；进程内重复创建不再互相挡。
const registry = new Map()

export function acquireHomeLock(hiveHome, options = {}) {
  const file = join(hiveHome, 'state.lock')
  const existing = registry.get(file)
  if (existing !== undefined) {
    existing.refs += 1
    return {
      lock: existing.lock,
      ok: existing.ok,
      alreadyHeld: true,
      release: () => { existing.refs -= 1 },
    }
  }
  const lock = new HomeLock(hiveHome, options)
  const ok = lock.acquire()
  const record = { lock, ok, refs: 1 }
  registry.set(file, record)
  return {
    lock,
    ok,
    alreadyHeld: false,
    release: () => {
      record.refs -= 1
      if (record.refs <= 0) {
        registry.delete(file)
        try { lock.release() } catch { /* 释放失败不影响退出 */ }
      }
    },
  }
}

export class HomeLock {
  constructor(hiveHome, options = {}) {
    this.file = join(hiveHome, 'state.lock')
    this.pid = process.pid
    this.host = options.host ?? hostname()
    this.token = randomBytes(8).toString('hex')
    this.heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS
    this.staleMs = options.staleMs ?? STALE_MS
    this.timer = undefined
    this.held = false
    this.readOnly = false
    this.reason = ''
  }

  read() {
    try { return JSON.parse(readFileSync(this.file, 'utf8')) } catch { return undefined }
  }

  /** 同机看 pid，跨机无法判活 → 一律按活处理（宁可不写，不可错写）。 */
  alive(info) {
    if (info === undefined || typeof info.pid !== 'number') return false
    if (info.host !== this.host) return true
    if (typeof info.host === 'string' && info.host !== this.host) return true
    if (info.pid === this.pid && info.token === this.token) return true
    try {
      process.kill(info.pid, 0)
      return true
    } catch (error) {
      return error?.code === 'EPERM'
    }
  }

  ageMs() {
    try { return Date.now() - statSync(this.file).mtimeMs } catch { return Number.POSITIVE_INFINITY }
  }

  /**
   * 抢锁。返回 true=可写；false=只读（reason 说明原因）。
   */
  acquire() {
    try { mkdirSync(dirname(this.file), { recursive: true }) } catch { /* 目录已在 */ }
    const existing = this.read()
    // 幂等：已经持有（同一 token）就不再重复抢，避免自己挡自己
    if (existing !== undefined && existing.token === this.token) {
      this.readOnly = false
      this.reason = ''
      return true
    }
    if (existing !== undefined && existing.token !== this.token
      && this.alive(existing) && this.ageMs() < this.staleMs) {
      this.readOnly = true
      this.reason = `另一个宿主正在写（pid=${existing.pid} · ${existing.host ?? '未知主机'}）`
      return false
    }
    if (!this.writeLock()) {
      this.readOnly = true
      this.reason = '锁文件写不进去'
      return false
    }
    this.held = true
    this.readOnly = false
    this.reason = ''
    this.startHeartbeat()
    return true
  }

  writeLock() {
    const body = JSON.stringify({
      pid: this.pid, host: this.host, token: this.token, since: new Date().toISOString(),
    })
    try {
      // 独占创建：已有锁就失败，绝不覆盖别人的锁
      if (createExclusive(this.file, body)) return true
      // 走到这里说明锁已被别人创建；若它已过期，清掉再抢一次
      const existing = this.read()
      if (existing !== undefined && !this.alive(existing) || this.ageMs() >= this.staleMs) {
        try { unlinkSync(this.file) } catch { /* 别人先清了 */ }
        return createExclusive(this.file, body)
      }
      return false
    } catch {
      return false
    }
  }

  startHeartbeat() {
    if (this.timer !== undefined) return
    this.timer = setInterval(() => this.touch(), this.heartbeatMs)
    this.timer.unref?.()
  }

  /** 心跳：只在自己仍持有时刷新，别人接管后不抢回。 */
  touch() {
    if (!this.held) return
    const info = this.read()
    if (info !== undefined && info.token !== this.token) { this.held = false; return }
    this.writeLock()
  }

  /** 释放：只有 token 对得上才删，避免删掉别人的锁。 */
  release() {
    if (this.timer !== undefined) { clearInterval(this.timer); this.timer = undefined }
    if (!this.held) return
    const info = this.read()
    if (info !== undefined && info.token !== this.token) { this.held = false; return }
    try { if (existsSync(this.file)) unlinkSync(this.file) } catch { /* 删不掉不影响退出 */ }
    this.held = false
  }
}
