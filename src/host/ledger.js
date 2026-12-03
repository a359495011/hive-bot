/**
 * 群账本：每群一本 append-only JSONL。
 *
 * 只负责「写事件、读尾部、修断裂」，不关心消息语义。
 * seq 每群单调递增；末行不完整时读取跳过、repair() 截断到最后一条完整行。
 *
 * @module @local/hive-bot/host/ledger
 */

import { existsSync, mkdirSync, openSync, closeSync, writeSync, fsyncSync, readFileSync, statSync, truncateSync, renameSync } from 'node:fs'
import { join } from 'node:path'

const MAX_TEXT = 2000

export class LedgerStore {
  constructor(root) {
    this.root = root
    this.lastSeq = new Map()
  }

  fileOf(groupId) {
    const safe = String(groupId).replace(/[^a-zA-Z0-9_-]/g, '_')
    return join(this.root, `group-${safe}.jsonl`)
  }

  ensureDir() {
    if (!existsSync(this.root)) mkdirSync(this.root, { recursive: true })
  }

  /** 读最后一条完整事件的 seq；文件不存在或全坏返回 0。 */
  seqOf(groupId) {
    if (this.lastSeq.has(groupId)) return this.lastSeq.get(groupId)
    const lines = this.completeLines(groupId)
    const last = lines.length === 0 ? undefined : lines[lines.length - 1]
    const seq = last?.seq ?? 0
    this.lastSeq.set(groupId, seq)
    return seq
  }

  /** 只返回能解析的完整行（末尾无换行或坏 JSON 的那行丢掉）。 */
  completeLines(groupId) {
    const file = this.fileOf(groupId)
    if (!existsSync(file)) return []
    const text = readFileSync(file, 'utf8')
    const chunks = text.split('\n')
    // 最后一个元素是末尾换行之后的空串；若文件不以换行结尾，它就是半行
    const tail = chunks.pop()
    const lines = []
    for (const chunk of chunks) {
      const trimmed = chunk.trim()
      if (trimmed === '') continue
      try { lines.push(JSON.parse(trimmed)) } catch { /* 坏行跳过 */ }
    }
    if (typeof tail === 'string' && tail.trim() !== '') {
      try { lines.push(JSON.parse(tail.trim())) } catch { /* 半行丢弃 */ }
    }
    return lines
  }

  /**
   * 追加一条事件：自动补 seq 与 at，同步落盘并 fsync。
   * 返回写入后的完整事件。
   */
  append(groupId, event) {
    this.ensureDir()
    const seq = this.seqOf(groupId) + 1
    const record = {
      v: 1,
      seq,
      ...event,
      ...event?.text === undefined ? {} : { text: String(event.text).slice(0, MAX_TEXT) },
      at: event?.at ?? Date.now(),
    }
    const file = this.fileOf(groupId)
    const fd = openSync(file, 'a')
    try {
      writeSync(fd, JSON.stringify(record) + '\n')
      try { fsyncSync(fd) } catch { /* 文件系统不支持就尽力 */ }
    } finally {
      closeSync(fd)
    }
    this.lastSeq.set(groupId, seq)
    return record
  }

  /** 最近 limit 条完整事件。 */
  readTail(groupId, limit = 60) {
    const lines = this.completeLines(groupId)
    return lines.slice(-Math.max(1, limit))
  }

  /** 全部完整事件（回填校验/迁移用）。 */
  readAll(groupId) {
    return this.completeLines(groupId)
  }

  /** 修断裂：把文件截断到最后一条完整行。返回被截掉的字节数。 */
  repair(groupId) {
    const file = this.fileOf(groupId)
    if (!existsSync(file)) return 0
    const text = readFileSync(file, 'utf8')
    if (text === '' || text.endsWith('\n')) return 0
    const cut = text.lastIndexOf('\n')
    const keep = cut < 0 ? 0 : cut + 1
    const before = statSync(file).size
    truncateSync(file, keep)
    this.lastSeq.delete(groupId)
    return before - keep
  }

  /** 群删除时：把账本移到 archive（不直接删）。 */
  archive(groupId, archiveDir) {
    const file = this.fileOf(groupId)
    if (!existsSync(file)) return undefined
    if (!existsSync(archiveDir)) mkdirSync(archiveDir, { recursive: true })
    const target = join(archiveDir, `${String(groupId).replace(/[^a-zA-Z0-9_-]/g, '_')}-${new Date().toISOString().slice(0, 7)}.jsonl`)
    renameSync(file, target)
    this.lastSeq.delete(groupId)
    return target
  }
}
