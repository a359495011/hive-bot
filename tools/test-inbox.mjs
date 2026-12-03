// 未消费投递：按 workId + seq 游标过滤账本。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GroupService } from '../src/host/groups.js'
import { LedgerStore } from '../src/host/ledger.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-inbox-'))
const state = { groups: [], messages: [], deliveries: [], waits: [] }
const store = { state, save() {}, load() { return state } }
const botA = { id: 'bot-a', name: '甲' }
const bots = { find: key => (key === '甲' || key === 'bot-a' ? botA : undefined), list: () => [botA] }
const ledger = new LedgerStore(join(dir, 'ledger'))
const groups = new GroupService(bots, store, { ledger }, { info() {}, warn() {} })

try {
  groups.create({ name: '群', members: ['甲'], protocol: 'legacy' })
  const gid = state.groups[0].id
  ledger.append(gid, { type: 'message', id: 'm1', text: '第一件事' })
  ledger.append(gid, { type: 'delivery', messageId: 'm1', workId: 'w1', bot: '甲', state: 'queued' })
  ledger.append(gid, { type: 'message', id: 'm2', text: '第二件事' })
  ledger.append(gid, { type: 'delivery', messageId: 'm2', workId: 'w1', bot: '甲', state: 'queued' })

  const all = groups.unconsumedFor({ workId: 'w1', groupId: gid, lastConsumedSeq: 0 })
  assert.equal(all.length, 2)
  assert.equal(all[1].text, '第二件事')
  console.log('✅ 游标 0：两条都未消费')

  const after = groups.unconsumedFor({ workId: 'w1', groupId: gid, lastConsumedSeq: all[0].seq })
  assert.equal(after.length, 1)
  assert.equal(after[0].messageId, 'm2')
  console.log('✅ 游标推进：只剩第二条')

  const none = groups.unconsumedFor({ workId: 'w1', groupId: gid, lastConsumedSeq: 999 })
  assert.equal(none.length, 0)
  console.log('✅ 游标覆盖全部：无未消费')

  console.log('\n收件箱：3/3 通过')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
