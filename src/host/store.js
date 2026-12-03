/**
 * Hive 本地状态存储。
 *
 * 一个 JSON 文件，防抖写入，坏文件自动改名留存 —— 不引入数据库依赖。
 * 位置：$DSH_HOME/hivebot/bots.json
 *
 * @module @local/hive-bot/host/store
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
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
  constructor(dshHome, hiveHome = join(dshHome, 'hivebot')) {
    this.file = join(hiveHome, 'bots.json')
    this.workspace = join(hiveHome, 'workspace')
    // 写者租约：抢到才写，抢不到整进程只读（fail-closed）。
    this.lock = new HomeLock(hiveHome)
    this.readOnly = false
    this.lastWriteBlocked = undefined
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
   * 防抖落盘：连续改动只写最后一次。
   * @param {{version:number, bots:object[]}} state
   */
  save(state) {
    if (this.readOnly) { this.lastWriteBlocked = this.lock.reason; return }
    this.pending = state
    if (this.timer !== undefined) return
    this.timer = setTimeout(() => {
      this.timer = undefined
      const snapshot = this.pending
      this.pending = undefined
      if (snapshot === undefined) return
      try { writeFileSync(this.file, JSON.stringify(snapshot, null, 2), 'utf8') } catch { /* 落盘失败不影响会话 */ }
    }, 120)
    this.timer.unref?.()
  }

  /** 立刻落盘（关闭前用）。 */
  flush() {
    if (this.readOnly) { this.lastWriteBlocked = this.lock.reason; return }
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined }
    const snapshot = this.pending
    this.pending = undefined
    if (snapshot === undefined) return
    try { writeFileSync(this.file, JSON.stringify(snapshot, null, 2), 'utf8') } catch { /* 同上 */ }
  }
}
