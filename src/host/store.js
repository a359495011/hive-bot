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
  constructor(dshHome) {
    this.file = join(dshHome, 'hivebot', 'bots.json')
    this.workspace = join(dshHome, 'hivebot', 'workspace')
    this.timer = undefined
    this.pending = undefined
  }

  /** 建目录并读入状态；坏文件改名留存后回到空态。 */
  load() {
    mkdirSync(dirname(this.file), { recursive: true })
    mkdirSync(this.workspace, { recursive: true })
    this.state = this.state ?? undefined
    let state = emptyState()
    if (existsSync(this.file)) {
      try {
        const parsed = JSON.parse(readFileSync(this.file, 'utf8'))
        if (parsed && Array.isArray(parsed.bots)) state = { version: VERSION, bots: parsed.bots, groups: parsed.groups ?? [], messages: parsed.messages ?? [], deliveries: parsed.deliveries ?? [] }
      } catch {
        const broken = `${this.file}.broken-${Date.now()}`
        try { renameSync(this.file, broken) } catch { /* 改名失败就忽略，反正回到空态 */ }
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
    if (this.timer !== undefined) { clearTimeout(this.timer); this.timer = undefined }
    const snapshot = this.pending
    this.pending = undefined
    if (snapshot === undefined) return
    try { writeFileSync(this.file, JSON.stringify(snapshot, null, 2), 'utf8') } catch { /* 同上 */ }
  }
}
