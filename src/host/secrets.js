/**
 * 密钥存储：值只落在 <hiveHome>/secrets.json（0600），不进 bots.json、不进日志、不进视图。
 *
 * v1 只做三件：存储、列举（不返回值）、全链路脱敏。
 * 卡片 UI 与一次性 ref 后置。
 *
 * @module @local/hive-bot/host/secrets
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

const MIN_VALUE = 6

/**
 * 作用域判定（纯函数）：
 * - 密钥 scope 为空 = 团队共享，人人可用；
 * - scope 非空 = 只有列出的 Bot 名可用；
 * - Bot 自己若配了 allowedSecrets，还必须包含该名字（双重门）。
 */
export function canUseSecret({ botName, botAllowed, secret }) {
  const name = String(botName ?? '')
  if (secret === undefined) return false
  const scope = Array.isArray(secret.scope) ? secret.scope : []
  if (scope.length > 0 && !scope.includes(name)) return false
  const allowed = Array.isArray(botAllowed) ? botAllowed : []
  if (allowed.length > 0 && !allowed.includes(secret.name)) return false
  return true
}

export class SecretStore {
  constructor(root) {
    this.file = join(root, 'secrets.json')
    this.values = new Map()
  }

  load() {
    if (!existsSync(this.file)) return this
    try {
      const raw = JSON.parse(readFileSync(this.file, 'utf8'))
      for (const item of raw.secrets ?? []) {
        if (typeof item?.name === 'string' && typeof item?.value === 'string') {
          this.values.set(item.name, { ...item })
        }
      }
    } catch { /* 坏文件按空处理，不覆盖 */ }
    return this
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true })
    const body = JSON.stringify({ version: 1, secrets: [...this.values.values()] }, null, 2)
    writeFileSync(this.file, body, { encoding: 'utf8', mode: 0o600 })
    try { chmodSync(this.file, 0o600) } catch { /* Windows 上尽力 */ }
  }

  add({ name, value, scope = [], by = '' }) {
    const key = String(name ?? '').trim()
    const secret = String(value ?? '')
    if (key === '') throw new Error('密钥名不能为空')
    if (secret.length < MIN_VALUE) throw new Error(`密钥至少 ${MIN_VALUE} 个字符`)
    if (secret.length > 20000) throw new Error('密钥过长')
    const record = {
      id: `sec-${randomUUID().slice(0, 8)}`,
      name: key,
      value: secret,
      scope: Array.isArray(scope) ? scope.map(String) : [],
      by: String(by ?? '').slice(0, 40),
      updatedAt: Date.now(),
    }
    this.values.set(key, record)
    this.save()
    return this.view(record)
  }

  remove(name) {
    const existed = this.values.delete(String(name ?? ''))
    if (existed) this.save()
    return existed
  }

  /** 只返回名字/作用域，永不返回值。 */
  list() {
    return [...this.values.values()].map(item => this.view(item))
  }

  view(item) {
    return { id: item.id, name: item.name, scope: item.scope ?? [], by: item.by, updatedAt: item.updatedAt }
  }

  /** 某 Bot 能用的密钥名（scope 为空 = 不限；否则按名字列表）。 */
  namesFor(botName) {
    return [...this.values.values()]
      .filter(item => (item.scope ?? []).length === 0 || item.scope.includes(botName))
      .map(item => item.name)
  }

  get(name) {
    return this.values.get(String(name ?? ''))?.value
  }

  /** 把已知值从一段文本里抹掉；长的先替换，避免短值破坏长值。 */
  redact(text) {
    let out = String(text ?? '')
    const entries = [...this.values.values()]
      .filter(item => typeof item.value === 'string' && item.value.length >= MIN_VALUE)
      .sort((a, b) => b.value.length - a.value.length)
    for (const item of entries) {
      out = out.split(item.value).join(`***${item.name}***`)
    }
    return out
  }

  /** 深度脱敏：字符串、数组、普通对象；不碰函数/类实例。 */
  redactDeep(value) {
    if (typeof value === 'string') return this.redact(value)
    if (Array.isArray(value)) return value.map(item => this.redactDeep(item))
    if (value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      const out = {}
      for (const [key, item] of Object.entries(value)) out[key] = this.redactDeep(item)
      return out
    }
    return value
  }
}
