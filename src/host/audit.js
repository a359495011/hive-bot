/**
 * 审计日志：append-only JSONL。
 *
 * 为什么单独一个文件：
 *   1. 拦截/暂停/面板操作必须留下可回查的证据，不能只在控制台一闪而过；
 *   2. 客户机器上没法翻开发者工具，出问题要能直接把文件回传；
 *   3. 写入失败绝不能影响主流程——审计是证据，不是业务。
 *
 * 位置：$DSH_HOME/hivebot/audit.jsonl（超过 5 MB 轮转为 audit.jsonl.1）。
 *
 * @module @local/hive-bot/host/audit
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** 单文件上限：超过就轮转，避免客户机器上无限长。 */
const DEFAULT_MAX_BYTES = 5 * 1024 * 1024

export class AuditLog {
  /**
   * @param {string} home - $DSH_HOME/hivebot
   * @param {{maxBytes?: number}} [options]
   */
  constructor(home, options = {}) {
    this.file = join(home, 'audit.jsonl')
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES
    this.failures = 0
    try { mkdirSync(dirname(this.file), { recursive: true }) } catch { /* 目录建不了，write 里会记失败 */ }
  }

  /**
   * 写一条审计。返回写入的行；写失败返回 undefined（不抛）。
   * @param {{kind:string, code?:string, message?:string, hint?:string, botId?:string, botName?:string, tool?:string, [key:string]: unknown}} entry
   */
  write(entry) {
    const row = { ts: Date.now(), ...entry }
    try {
      if (existsSync(this.file) && statSync(this.file).size >= this.maxBytes) {
        try { renameSync(this.file, `${this.file}.1`) } catch { /* 轮转失败就继续追加 */ }
      }
      appendFileSync(this.file, JSON.stringify(row) + '\n', 'utf8')
      return row
    } catch {
      this.failures += 1
      return undefined
    }
  }

  /**
   * 读最近几条，可按 kind / botId / tool 过滤。
   * @param {{limit?:number, kind?:string, botId?:string, tool?:string, code?:string}} [query]
   */
  read(query = {}) {
    const limit = Math.min(Math.max(Number(query.limit ?? 50) || 50, 1), 500)
    if (!existsSync(this.file)) return []
    let text = ''
    try { text = readFileSync(this.file, 'utf8') } catch { return [] }
    const rows = []
    for (const line of text.split('\n')) {
      if (line.trim() === '') continue
      try {
        const row = JSON.parse(line)
        if (row === null || typeof row !== 'object') continue
        if (query.kind !== undefined && row.kind !== query.kind) continue
        if (query.botId !== undefined && row.botId !== query.botId) continue
        if (query.tool !== undefined && row.tool !== query.tool) continue
        if (query.code !== undefined && row.code !== query.code) continue
        rows.push(row)
      } catch { /* 半行/坏行跳过，不影响读取 */ }
    }
    return rows.slice(-limit)
  }

  /** 给自检用的体量摘要，不读全文件。 */
  stats() {
    try {
      const size = existsSync(this.file) ? statSync(this.file).size : 0
      return { file: this.file, bytes: size, failures: this.failures }
    } catch {
      return { file: this.file, bytes: 0, failures: this.failures }
    }
  }
}
