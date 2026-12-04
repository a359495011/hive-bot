/**
 * Hive 本地状态存储。
 *
 * 一个 JSON 文件，防抖写入，坏文件自动改名留存 —— 不引入数据库依赖。
 * 位置：$DSH_HOME/hivebot/bots.json
 *
 * @module @local/hive-bot/host/store
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, openSync, fsyncSync, closeSync, unlinkSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { HomeLock } from './home-lock.js'

const VERSION = 1

/** 状态文件里一个 Bot 的持久化形状。 */
export function emptyState() {
  return { version: VERSION, bots: [] }
}

/**
 * 读写 Hive 的本地状态文件。
 */
export class BotStore {
  /**
   * @param {string} dshHome - DSH 家目录（$DSH_HOME）。
   */
  constructor(dshHome, hiveHome = join(dshHome, 'hivebot'), options = {}) {
    this.file = join(hiveHome, 'bots.json')
    this.workspace = join(hiveHome, 'workspace')
    // 写者租约：抢到才写，抢不到整进程只读（fail-closed）。
    // 同进程第二个实例同样只读——这是安全属性，不为方便而放宽。
    this.hiveHome = hiveHome
    this.lock = new HomeLock(hiveHome)
    this.readOnly = false
    this.lastWriteBlocked = undefined
    // 写入被丢弃时必须有人知道：默认不静默
    this.onBlocked = options.onBlocked
    this.timer = undefined
    this.pending = undefined
  }

  /** 建目录并读入状态；坏文件改名留存后回到空态。 */
  load() {
    mkdirSync(dirname(this.file), { recursive: true })
    mkdirSync(this.workspace, { recursive: true })
    // 先抢租约再读：读端也要知道自己是不是唯一的写者。
    this.readOnly = !this.lock.acquire()
    this.state = this.state ?? undefined
    this.lastLoad = { broken: false, invalid: false }
    let state = emptyState()
    if (existsSync(this.file)) {
      try {
        const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
        // 保留磁盘上的所有字段：只校验 bots，其余原样带回来。
        // 早先版本在这里重建对象，漏了 queue/throttle，导致每次重启丢队列。
        if (parsed && Array.isArray(parsed.bots)) {
          state = { ...parsed, version: VERSION }
        } else {
          // JSON 合法但形状不对：不静默当空态，标记出来让上层写审计。
          this.lastLoad = { broken: false, invalid: true, reason: 'bots-not-array' }
        }
      } catch {
        const broken = `${this.file}.broken-${Date.now()}`
        let backupPath
        try { renameSync(this.file, broken); backupPath = broken } catch { /* 改名失败就忽略，反正回到空态 */ }
        this.lastLoad = { broken: true, invalid: false, backupPath }
      }
    }
    this.state = state
    return state
  }

  /**
   * 原子落盘：temp → fsync → rename。
   * 任何一步失败都保留旧文件；绝不出现「写了一半的 bots.json」。
   * Windows 上 rename 可能被占用，重试 6 次（每次 40ms）。
   */
  writeAtomic(snapshot) {
    const tmp = `${this.file}.tmp-${process.pid}-${Date.now()}`
    let fd
    try {
      const body = JSON.stringify(snapshot, null, 2)
      fd = openSync(tmp, 'w')
      writeFileSync(fd, body, 'utf8')
      try { fsyncSync(fd) } catch { /* 某些文件系统不支持，尽力而为 */ }
      closeSync(fd)
      fd = undefined
      for (let attempt = 1; ; attempt += 1) {
        try { renameSync(tmp, this.file); break } catch (error) {
          const retriable = error?.code === 'EPERM' || error?.code === 'EBUSY' || error?.code === 'EACCES'
          if (!retriable || attempt >= 6) throw error
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 40)
        }
      }
      this.lastWriteError = undefined
      return true
    } catch (error) {
      this.lastWriteError = String(error?.message ?? error)
      try { if (fd !== undefined) closeSync(fd) } catch { /* 已关 */ }
      try { if (existsSync(tmp)) unlinkSync(tmp) } catch { /* 清不掉就留给下次 */ }
      return false
    }
  }

  /**
   * 防抖落盘：连续改动只写最后一次。
   * @param {{version:number, bots:object[]}} state
   */
  /** 释放写者锁与定时器；先把待写内容落盘，绝不丢。 */
  dispose() {
    if (this.pending !== undefined && !this.readOnly) {
      const snapshot = this.pending
      this.pending = undefined
      try { this.writeAtomic(snapshot) } catch { /* 落盘失败无法补偿，交给上层日志 */ }
    }
    if (this.timer !== undefined) {
      clearTimeout(this.timer)
      this.timer = undefined
    }
    try { this.lock.release() } catch { /* 释放失败不影响退出 */ }
  }

  /** 写入被拦时必须留痕并通知上层，不许静默丢弃。 */
  blockedWrite() {
    this.lastWriteBlocked = this.lock.reason
    try { this.onBlocked?.(this.lastWriteBlocked) } catch { /* 上层回调失败不影响主流程 */ }
  }

  save(state) {
    if (this.readOnly) { this.blockedWrite(); return }
    this.pending = state
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const snapshot = this.pending
      this.pending = undefined
      if (snapshot === undefined) return
      this.writeAtomic(snapshot)
    }, 120)
    this.timer.unref?.()
  }

  /** 立刻落盘（关闭前用）。 */
  flush() {
    if (this.readOnly) { this.blockedWrite(); return }
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined }
    const snapshot = this.pending
    this.pending = undefined
    if (snapshot === undefined) return
    this.writeAtomic(snapshot)
  }
}
