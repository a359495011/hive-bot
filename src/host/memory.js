/**
 * Hive 长期记忆：Bot 自己的 + 团队共享的。
 *
 * 只存「该跨会话留下来的事」：用户偏好、决定、纠正、不该再问的事实。
 * 设计取舍（对齐 ds-bot 的行为，不复制实现）：
 *   - 纯 Markdown，一行一条，人能直接读和改；
 *   - 每条带来源与时间，可审计；
 *   - 每次变更写 journal.jsonl，可反查、可撤销（v1 只记录，不做撤销 UI）；
 *   - 超限先丢最旧的活跃条目，不阻断保存。
 *
 * @module @local/hive-bot/host/memory
 */

import { mkdirSync, readFileSync, writeFileSync, appendFileSync, existsSync } from 'node:fs'
import { writeFileAtomic } from './atomic.js'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { tidyScope } from './memory-tidy.js'

const LIMITS = { team: 4000, own: 8000, group: 6000 }
const MAX_ENTRY = 300
const HEADER = { team: '# 团队记忆', own: '# Bot 记忆', group: '# 群记忆' }

/** 看起来像密钥的内容一律拒收——记忆是数据，不是保险箱。 */
const SECRET_LIKE = /(sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY)/

const ENTRY = /^- (m-[a-z0-9]{6}) (.+?)(?: \[source: (.*?); added: (.*?); by: (.*?)\])?$/

export function looksLikeSecret(text) {
  return SECRET_LIKE.test(String(text ?? ''))
}

export class MemoryStore {
  /**
   * @param {string} root - 记忆根目录（<hiveHome>/memory）。
   * @param {object} [options]
   */
  constructor(root, options = {}) {
    this.root = root
    this.limits = { ...LIMITS, ...(options.limits ?? {}) }
    this.journalPath = join(root, 'journal.jsonl')
  }

  fileOf(scope, botId) {
    if (scope === 'team') return join(this.root, 'team.md')
    if (scope === 'group') return join(this.root, 'groups', String(botId), 'MEMORY.md')
    return join(this.root, 'bots', String(botId), 'MEMORY.md')
  }

  ensure(file) {
    const dir = dirname(file)
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true })
    if (!existsSync(file)) writeFileAtomic(file, `${scopeHeader(file)}\n\n`)
  }

  /** 读全部条目（按文件顺序，旧 → 新）。 */
  read(scope, botId) {
    if (scope !== 'team' && (typeof botId !== 'string' || botId === '')) return []
    const file = this.fileOf(scope, botId)
    if (!existsSync(file)) return []
    const lines = readFileSync(file, 'utf8').split(/\r?\n/)
    const entries = []
    for (const line of lines) {
      const match = line.match(ENTRY)
      if (match === null) continue
      entries.push({
        id: match[1],
        text: match[2],
        source: match[3] ?? '',
        added: match[4] ?? '',
        by: match[5] ?? '',
        scope,
      })
    }
    return entries
  }

  /** 写回全部条目（保留标题）。 */
  write(scope, botId, entries) {    const file = this.fileOf(scope, botId)
    this.ensure(file)
    const header = HEADER[scope] ?? HEADER.own
    const body = entries
      .map(entry => `- ${entry.id} ${entry.text} [source: ${entry.source}; added: ${entry.added}; by: ${entry.by}]`)
      .join('\n')
    writeFileAtomic(file, `${header}\n\n${body}${body === '' ? '' : '\n'}`)
  }

  /**
   * 整理一个作用域：合并重复、超限下沉。
   * 退役条目不删除，追加到 retired.jsonl；pinned 不淘汰。
   */
  tidy(scope, botId, options = {}) {
    const entries = this.read(scope, botId)
    if (entries.length === 0) return { kept: 0, retired: 0, merged: 0 }
    const mapped = entries.map(item => ({ ...item, addedAt: Date.parse(item.added) || 0 }))
    const result = tidyScope(mapped, options)
    if (result.retired.length === 0) return { kept: entries.length, retired: 0, merged: 0 }
    this.write(scope, botId, result.kept.map(item => ({
      id: item.id, text: item.text, source: item.source, added: item.added, by: item.by,
    })))
    const file = join(this.root, 'retired.jsonl')
    mkdirSync(this.root, { recursive: true })
    for (const item of result.retired) {
      appendFileSync(file, JSON.stringify({
        ts: new Date().toISOString(), scope, botId: botId ?? '', ...item,
      }) + '\n', 'utf8')
    }
    this.journal({ action: 'tidy', scope, botId: botId ?? '', kept: result.kept.length, retired: result.retired.length })
    return { kept: result.kept.length, retired: result.retired.length, merged: result.mergedCount }
  }

  journal(record) {
    try {
      mkdirSync(this.root, { recursive: true })
      appendFileSync(this.journalPath, JSON.stringify({ ts: new Date().toISOString(), ...record }) + '\n', 'utf8')
    } catch {
      /* 审计写不进去不能阻断记忆本身 */
    }
  }

  /**
   * 新增一条。text 超长拒绝；像密钥的拒绝；超限丢最旧。
   * @returns {{entry: object, evicted: number}}
   */
  add({ scope = 'own', botId, text, source = '', by = '' }) {
    const body = String(text ?? '').trim()
    if (body === '') throw new Error('记住的内容不能为空')
    if (body.length > MAX_ENTRY) throw new Error(`单条记忆不超过 ${MAX_ENTRY} 字（现在是 ${body.length} 字），拆成几条`)
    if (looksLikeSecret(body)) throw new Error('这段看起来像密钥或密码，记忆不保存这类内容')
    if (scope !== 'team' && (typeof botId !== 'string' || botId === '')) throw new Error('Bot 作用域需要 botId')

    const entries = this.read(scope, botId)
    const entry = {
      id: `m-${randomUUID().replace(/-/g, '').slice(0, 6)}`,
      text: body,
      source: String(source ?? '').slice(0, 120),
      added: new Date().toISOString().slice(0, 10),
      by: String(by ?? '').slice(0, 40),
      scope,
    }
    entries.push(entry)

    // 超限：从最旧的开始丢，直到进入限额。
    let evicted = 0
    const limit = this.limits[scope] ?? this.limits.own
    const size = () => entries.reduce((sum, item) => sum + item.text.length + 40, 0)
    while (entries.length > 1 && size() > limit) {
      entries.shift()
      evicted += 1
    }

    this.write(scope, botId, entries)
    this.journal({ action: 'add', scope, botId: botId ?? '', id: entry.id, text: entry.text, evicted, by })
    return { entry, evicted }
  }

  /** 按 id 删除。 */
  remove({ scope = 'own', botId, id, by = '' }) {
    const entries = this.read(scope, botId)
    const index = entries.findIndex(item => item.id === id)
    if (index < 0) throw new Error(`没有这条记忆：${id}`)
    const [removed] = entries.splice(index, 1)
    this.write(scope, botId, entries)
    this.journal({ action: 'remove', scope, botId: botId ?? '', id, text: removed.text, by })
    return removed
  }

  /** 关键词检索（不分词，包含匹配；中文按子串）。 */
  search({ scope = 'own', botId, query = '', limit = 20 }) {
    const needle = String(query ?? '').trim().toLowerCase()
    const entries = this.read(scope, botId)
    const hits = needle === ''
      ? entries
      : entries.filter(item => item.text.toLowerCase().includes(needle))
    return hits.slice(-Math.max(1, Math.min(50, Number(limit) || 20)))
  }

  /**
   * 给 prompt / 投递用的摘要：团队在前、自己在后，各截断。
   * 没有条目返回空串——调用方据此决定要不要注入。
   */
  digest({ botId, teamChars = 300, ownChars = 500 } = {}) {
    const cut = (list, max) => {
      const lines = list.map(item => `- ${item.text}`)
      let out = ''
      for (const line of lines) {
        if ((out + line).length > max) break
        out += (out === '' ? '' : '\n') + line
      }
      return out
    }
    const team = cut(this.read('team'), teamChars)
    const own = botId === undefined ? '' : cut(this.read('own', botId), ownChars)
    if (team === '' && own === '') return ''
    const parts = []
    if (team !== '') parts.push(`【团队记忆】\n${team}`)
    if (own !== '') parts.push(`【我的记忆】\n${own}`)
    return parts.join('\n\n')
  }
}

function scopeHeader(file) {
  return file.includes(`${'bots'}`) ? HEADER.own : HEADER.team
}
