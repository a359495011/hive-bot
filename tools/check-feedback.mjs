// check-feedback.mjs —— 蜂后侧回流闸门：契约校验 + 隐私扫描
//
// 双层蒸馏的第一道硬门：工蜂上行的是"脱敏结构化数据"，这里负责**不信工蜂、自己再验一遍**。
// 出现任何客户可识别信息 → 整包拒收（不部分接收、不静默过滤）。
//
// 用法:
//   node tools/check-feedback.mjs <file.json> [more.json...]
//   node tools/check-feedback.mjs --dir <dir>
// 退出码: 0 全过；1 有拒收
//
// 也可被 tools/macro-distill.mjs 作为模块复用：import { validateFeedback } from './check-feedback.mjs'

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** 禁止出现的字段名（任意层级，大小写不敏感）。 */
export const FORBIDDEN_KEYS = [
  'customer', 'customername', 'client', 'buyer', 'shopname', 'storename', 'shop',
  'phone', 'mobile', 'email', 'wechat', 'qq', 'address', 'receiver',
  'orderid', 'orderno', 'order', 'tracking', 'product', 'productname', 'sku',
  'price', 'amount', 'inventory', 'stock', 'commission', 'cost',
  'chat', 'transcript', 'conversation', 'messages', 'rawtext',
]

/** 禁止出现的文本特征（值里出现即违规）。 */
export const FORBIDDEN_PATTERNS = [
  { name: '手机号', re: /1[3-9]\d{9}/ },
  { name: '邮箱', re: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: '长数字串（疑似订单号）', re: /\b\d{12,}\b/ },
  { name: '金额', re: /\d+(\.\d{1,2})?\s*元/ },
  { name: 'URL', re: /https?:\/\// },
  { name: '疑似聊天原文（引号长句）', re: /["“][^"”]{80,}["”]/ },
]

const VALID_OUTCOMES = new Set(['resolved', 'handoff', 'unresolved'])

/** 递归收集所有键与所有字符串值。 */
function collect(value, path, keys, strings) {
  if (Array.isArray(value)) {
    value.forEach((entry, index) => collect(entry, `${path}[${index}]`, keys, strings))
    return
  }
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      keys.push({ key: key.toLowerCase(), path: path === '' ? key : `${path}.${key}` })
      collect(child, path === '' ? key : `${path}.${key}`, keys, strings)
    }
    return
  }
  if (typeof value === 'string') strings.push({ path, value })
}

/**
 * 校验一个回流包。
 * @returns {{ok:boolean, errors:string[], stats:{records:number, industries:string[]}}}
 */
export function validateFeedback(payload) {
  const errors = []
  const stats = { records: 0, industries: [] }

  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    return { ok: false, errors: ['顶层必须是对象'], stats }
  }
  if (payload.schemaVersion !== 1) errors.push(`schemaVersion 必须为 1，收到 ${String(payload.schemaVersion)}`)
  if (typeof payload.sourceWorker !== 'string' || !/^w-[A-Za-z0-9-]{4,}$/.test(payload.sourceWorker)) {
    errors.push('sourceWorker 必须是匿名设备码（w-xxxx），不得含客户/店铺名')
  }
  if (typeof payload.period !== 'string' || payload.period.trim() === '') errors.push('缺 period')
  if (typeof payload.industry !== 'string' || payload.industry.trim() === '') errors.push('缺 industry')
  if (typeof payload.scene !== 'string' || payload.scene.trim() === '') errors.push('缺 scene')

  const records = Array.isArray(payload.records) ? payload.records : []
  stats.records = records.length
  if (records.length === 0) errors.push('records 为空（没有可蒸馏的数据）')

  records.forEach((record, index) => {
    const at = `records[${index}]`
    if (record === null || typeof record !== 'object') { errors.push(`${at} 不是对象`); return }
    if (typeof record.questionPattern !== 'string' || record.questionPattern.trim() === '') {
      errors.push(`${at}.questionPattern 必须是非空字符串（问题骨架）`)
    }
    if (typeof record.strategy !== 'string' || record.strategy.trim() === '') {
      errors.push(`${at}.strategy 必须是非空字符串（应对策略结构）`)
    }
    if (!VALID_OUTCOMES.has(record.outcome)) {
      errors.push(`${at}.outcome 必须是 resolved/handoff/unresolved，收到 ${String(record.outcome)}`)
    }
    if (typeof record.occurrences !== 'number' || !Number.isFinite(record.occurrences) || record.occurrences < 1) {
      errors.push(`${at}.occurrences 必须是 ≥1 的数字`)
    }
  })

  // 字段名扫描
  const keys = []
  const strings = []
  collect(payload, '', keys, strings)
  for (const { key, path } of keys) {
    if (FORBIDDEN_KEYS.includes(key)) errors.push(`禁止字段 ${path}（字段名 ${key}）`)
  }
  // 值扫描
  for (const { path, value } of strings) {
    for (const pattern of FORBIDDEN_PATTERNS) {
      if (pattern.re.test(value)) errors.push(`禁止内容 ${path}：疑似${pattern.name}`)
    }
  }

  if (typeof payload.industry === 'string' && payload.industry.trim() !== '') stats.industries = [payload.industry.trim()]
  return { ok: errors.length === 0, errors, stats }
}

// ── CLI ──
function listFiles(args) {
  const dirIndex = args.indexOf('--dir')
  if (dirIndex >= 0) {
    const dir = args[dirIndex + 1]
    return readdirSync(dir).filter(name => name.endsWith('.json')).map(name => join(dir, name))
  }
  return args.filter(a => a.endsWith('.json'))
}

const isMain = process.argv[1] !== undefined && process.argv[1].endsWith('check-feedback.mjs')
if (isMain) {
  const files = listFiles(process.argv.slice(2))
  if (files.length === 0) { console.error('用法: node tools/check-feedback.mjs <file.json…> | --dir <dir>'); process.exit(2) }
  let bad = 0
  for (const file of files) {
    let payload
    try { payload = JSON.parse(readFileSync(file, 'utf8')) } catch (error) { console.log(`⛔ ${file} JSON 解析失败：${error.message}`); bad += 1; continue }
    const result = validateFeedback(payload)
    if (result.ok) console.log(`✅ ${file}  记录 ${result.stats.records} 条`)
    else { bad += 1; console.log(`⛔ ${file} 拒收 ${result.errors.length} 项：`); for (const e of result.errors.slice(0, 8)) console.log('   - ' + e) }
  }
  console.log(`\n合计 ${files.length} 个包，拒收 ${bad} 个`)
  process.exit(bad === 0 ? 0 : 1)
}
