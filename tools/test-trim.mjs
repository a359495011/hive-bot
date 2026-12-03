// 热视图裁剪：有账本时 state 每群只留 60 条；账本仍有全量。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GroupService } from '../src/host/groups.js'
import { LedgerStore } from '../src/host/ledger.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-trim-'))
const state = { groups: [], messages: [], deliveries: [], waits: [] }
const store = { state, save() {}, load() { return state } }
const bot = { id: 'bot-a', name: '甲' }
const bots = { find: key => (key === 'bot-a' || key === '甲' ? bot : undefined), list: () => [bot] }
const queue = { enqueue: () => ({ accepted: true }), state: () => ({ queue: [], history: [] }) }
const ledger = new LedgerStore(join(dir, 'ledger'))
const groups = new GroupService(bots, store, { queue, ledger }, { info() {}, warn() {} })

try {
  groups.create({ name: '群', members: ['甲'], protocol: 'visible' })
  const gid = state.groups[0].id
  for (let i = 0; i < 75; i += 1) {
    await groups.post({ group: '群', text: `消息 ${i}`, fromBot: '甲', kind: 'visible' })
  }
  const hot = state.messages.filter(item => item.groupId === gid).length
  assert.ok(hot <= 61, `热视图应 <=61，实际 ${hot}`)
  assert.ok(hot >= 59, `热视图不应裁太狠，实际 ${hot}`)
  const fromLedger = groups.history('群', 200).messages.length
  assert.equal(fromLedger, 75, `账本应保留全量，实际 ${fromLedger}`)
  console.log(`✅ 热视图 ${hot} 条 / 账本 ${fromLedger} 条`)

  // 无账本：不裁剪，避免丢数据
  const plain = new GroupService(bots, store, { queue }, { info() {}, warn() {} })
  const before = state.messages.length
  await plain.post({ group: '群', text: '无账本', fromBot: '甲', kind: 'visible' })
  assert.equal(state.messages.length, before + 1)
  console.log('✅ 无账本：不裁剪')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
