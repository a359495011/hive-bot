#!/usr/bin/env node
/**
 * 原创门禁：拿本仓代码和本机 ds-bot 做逐段比对，防止「对标」滑成「搬运」。
 *
 * 判据（任一不达标即退出码 1）：
 *   1. 与 ds-bot 逐文件 sha256 相同：必须 0。
 *   2. 单文件 8-token 片段命中率：≤ 5%。
 *   3. 最长连续相同 token：< 24。
 *
 * 用法：node tools/orig-gate.mjs [--ds <dir>] [--json]
 * ds-bot 不存在时跳过比对（退出码 0），并在输出里说明。
 */
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from 'node:fs'
import { join, extname, relative } from 'node:path'
import { createHash } from 'node:crypto'

const ROOT = process.cwd()
const CODE = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx'])
const SKIP_DIR = /(^|[\\/])(node_modules|\.git|dist|_backup[^\\/]*)([\\/]|$)/
const MAX_RATIO = 0.05
const MIN_RUN = 24

const args = process.argv.slice(2)
const dsArg = args.includes('--ds') ? args[args.indexOf('--ds') + 1] : undefined
const DS_ROOT = dsArg ?? 'C:/Users/Administrator/.dsh/profiles/desktop/node_modules/ds-bot'

const walk = (dir, skipSelf = true) => {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (skipSelf && SKIP_DIR.test(full)) continue
    let st
    try { st = statSync(full) } catch { continue }
    if (st.isDirectory()) out.push(...walk(full, skipSelf))
    else if (CODE.has(extname(name))) out.push(full)
  }
  return out
}
const tok = text => (text
  .replace(/\/\*[\s\S]*?\*\//g, ' ')
  .replace(/^[ \t]*\/\/.*$/gm, ' ')
  .match(/[A-Za-z_$][\w$]*|[\u4e00-\u9fa5]{2,}|\d+/g) ?? [])
const h1 = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) } return h >>> 0 }
const h2 = s => { let h = 0x9747b28c; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x5bd1e995) ^ (h >>> 13) } return h >>> 0 }
const key = (a, i, L) => { const s = a.slice(i, i + L).join('\u001f'); return h1(s).toString(36) + ':' + h2(s).toString(36) }

const ours = walk(ROOT)
const results = { at: new Date().toISOString(), dsRoot: DS_ROOT, dsPresent: existsSync(DS_ROOT), files: [], identical: [], longestRun: 0, failures: [] }

if (!results.dsPresent) {
  console.log(`SKIP: ds-bot 不在 ${DS_ROOT}，跳过比对（门禁不判红）。`)
  process.exit(0)
}

// 1) 逐文件 sha256
const dsFiles = walk(DS_ROOT, false)
const ourHash = new Map()
for (const f of ours) ourHash.set(createHash('sha256').update(readFileSync(f)).digest('hex'), relative(ROOT, f))
for (const f of dsFiles) {
  const h = createHash('sha256').update(readFileSync(f)).digest('hex')
  if (ourHash.has(h)) results.identical.push({ ours: ourHash.get(h), theirs: f })
}

// 2) 8-gram 命中率
const ds8 = new Set()
const dsTok = dsFiles.map(f => tok(readFileSync(f, 'utf8')))
for (const toks of dsTok) for (let i = 0; i + 8 <= toks.length; i++) ds8.add(key(toks, i, 8))
for (const f of ours) {
  const toks = tok(readFileSync(f, 'utf8'))
  const total = Math.max(0, toks.length - 7)
  if (total === 0) continue
  let hits = 0
  for (let i = 0; i < total; i++) if (ds8.has(key(toks, i, 8))) hits++
  const ratio = hits / total
  const row = { file: relative(ROOT, f), total, hits, ratio }
  results.files.push(row)
  if (ratio > MAX_RATIO) results.failures.push(`8-gram 命中率 ${(ratio * 100).toFixed(2)}% > ${MAX_RATIO * 100}%：${row.file}`)
}

// 3) 最长连续相同 token
const ds16 = new Set()
for (const toks of dsTok) for (let i = 0; i + 16 <= toks.length; i++) ds16.add(key(toks, i, 16))
let run = 0
for (const f of ours) {
  const toks = tok(readFileSync(f, 'utf8'))
  let best = 0
  for (let i = 0; i + 16 <= toks.length; i++) {
    if (!ds16.has(key(toks, i, 16))) continue
    let len = 16
    while (i + len < toks.length && ds16.has(key(toks, i + len - 15, 16))) len++
    if (len > best) best = len
  }
  if (best > run) run = best
}
results.longestRun = run
if (run >= MIN_RUN) results.failures.push(`最长连续相同 token = ${run}，需 < ${MIN_RUN}`)
if (results.identical.length > 0) results.failures.push(`与 ds-bot 完全相同的文件 ${results.identical.length} 个`)

results.files.sort((a, b) => b.ratio - a.ratio)
const worst = results.files.slice(0, 8)
const totalShards = results.files.reduce((sum, r) => sum + r.total, 0)
const totalHits = results.files.reduce((sum, r) => sum + r.hits, 0)

console.log(`ds-bot: ${dsFiles.length} 文件；本仓: ${ours.length} 文件`)
console.log(`8-gram: ${totalHits}/${totalShards} = ${(totalHits / totalShards * 100).toFixed(2)}%（阈值 ≤ ${MAX_RATIO * 100}%）`)
for (const r of worst) console.log(`  ${(r.ratio * 100).toFixed(2)}%  ${r.file}`)
console.log(`最长连续相同 token: ${run}（阈值 < ${MIN_RUN}）`)
console.log(`完全相同的文件: ${results.identical.length}（阈值 0）`)

try {
  writeFileSync(join(ROOT, 'orig-gate.json'), JSON.stringify(results, null, 2), 'utf8')
} catch { /* 报告写不了不阻断判定 */ }

if (results.failures.length > 0) {
  console.error('\n门禁失败：')
  for (const line of results.failures) console.error(`- ${line}`)
  process.exit(1)
}
console.log('\n门禁通过。')
