#!/usr/bin/env node
/**
 * 回填账本：把 bots.json 里的历史消息与投递写成账本事件。
 *
 * 默认空转（只报数）；--apply 才写盘，写前备份 bots.json。
 * 写后校验：每群事件数 = 消息数 + 投递数，seq 连续且不重复。
 */
import { readFileSync, copyFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { createHash } from 'node:crypto'
import { LedgerStore } from '../src/host/ledger.js'

const apply = process.argv.includes('--apply')
const hiveHome = process.env.HIVE_DATA_DIR ?? join(homedir(), '.dsh', 'hivebot')
const statePath = join(hiveHome, 'bots.json')
if (!existsSync(statePath)) { console.error(`找不到 ${statePath}`); process.exit(2) }

const state = JSON.parse(readFileSync(statePath, 'utf8'))
const groups = state.groups ?? []
const messages = state.messages ?? []
const deliveries = state.deliveries ?? []
const ledger = new LedgerStore(join(hiveHome, 'ledger'))

let totalEvents = 0
const plan = []
for (const group of groups) {
  const msgs = messages.filter(item => item.groupId === group.id)
  const dels = deliveries.filter(item => item.groupId === group.id)
  const events = [
    ...msgs.map(item => ({ type: 'message', id: item.id, from: item.from, text: item.text, route: item.route, mentions: item.mentions, kind: item.kind, callId: item.callId, traceId: item.traceId, at: item.createdAt })),
    ...dels.map(item => ({ type: 'delivery', messageId: item.messageId, bot: state.bots?.find?.(b => b.id === item.targetBotId)?.name ?? item.targetBotId, state: item.state, at: item.createdAt })),
  ]
  totalEvents += events.length
  plan.push({ group: group.id, name: group.name, messages: msgs.length, deliveries: dels.length, events })
}

console.log(`群 ${groups.length} 个 · 消息 ${messages.length} 条 · 投递 ${deliveries.length} 条 · 计划事件 ${totalEvents} 条`)
for (const item of plan) console.log(`  ${item.name ?? item.group}: 消息 ${item.messages} + 投递 ${item.deliveries} = ${item.events.length}`)

if (!apply) {
  console.log('\n空转结束。加 --apply 才写盘。')
  process.exit(0)
}

const backup = `${statePath}.bak-backfill-${Date.now()}`
copyFileSync(statePath, backup)
console.log(`\n已备份 bots.json → ${backup} (sha256 ${createHash('sha256').update(readFileSync(backup)).digest('hex').slice(0, 12)})`)

let written = 0
for (const item of plan) {
  for (const event of item.events) { ledger.append(item.group, event); written += 1 }
}

// 校验
let failed = 0
for (const item of plan) {
  const all = ledger.readAll(item.group)
  const seqs = all.map(event => event.seq)
  const unique = new Set(seqs).size === seqs.length
  const contiguous = seqs.every((seq, index) => seq === index + 1)
  const ok = all.length === item.events.length && unique && contiguous
  if (!ok) { failed += 1; console.error(`❌ ${item.group}: 写入 ${all.length}/${item.events.length} unique=${unique} contiguous=${contiguous}`) }
}
console.log(`\n写入 ${written} 条；校验${failed === 0 ? '通过' : `失败 ${failed} 群`}`)
process.exit(failed === 0 ? 0 : 1)
