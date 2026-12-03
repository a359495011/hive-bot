// 切读：history() 优先读账本，折叠出消息与投递；无账本回退 state。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { GroupService } from '../src/host/groups.js'
import { LedgerStore } from '../src/host/ledger.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-read-'))
const state = { groups: [], messages: [], deliveries: [], waits: [] }
const store = { state, save() {}, load() { return state } }
const botA = { id: 'bot-a', name: '甲' }
const botB = { id: 'bot-b', name: '乙' }
const bots = {
  find: key => ({ 'bot-a': botA, 'bot-b': botB, '甲': botA, '乙': botB })[key],
  list: () => [botA, botB],
}
const queue = { enqueue: () => ({ accepted: true }), state: () => ({ queue: [], history: [] }) }
const ledger = new LedgerStore(join(dir, 'ledger'))
const groups = new GroupService(bots, store, { queue, ledger }, { info() {}, warn() {} })

try {
  groups.create({ name: '测试群', members: ['甲', '乙'], protocol: 'legacy' })
  await groups.post({ group: '测试群', text: '人说话' })
  await groups.post({ group: '测试群', text: '只发言', fromBot: '甲', kind: 'visible' })
  const gid = state.groups[0].id
  groups.recordReply({ task: { groupId: gid, messageId: 'm-x', botId: 'bot-b', targetBotId: 'bot-b' }, reply: '回复内容' })

  const history = groups.history('测试群', 20)
  assert.ok(history.messages.length >= 3)
  assert.ok(history.messages.some(item => item.text === '人说话'))
  assert.ok(history.messages.some(item => item.route === 'reply' && item.text === '回复内容'))
  assert.ok(history.messages.some(item => Array.isArray(item.deliveries) && item.deliveries.length > 0))
  console.log('✅ 账本读：消息/投递/回复都能折叠出来')

  // 无账本实例：回退 state
  const plain = new GroupService(bots, store, { queue }, { info() {}, warn() {} })
  const legacy = plain.history('测试群', 20)
  assert.ok(legacy.messages.length > 0)
  console.log('✅ 无账本：回退 state 正常')

  console.log(`\n切读：2/2 通过（账本 ${history.messages.length} 条 / state ${legacy.messages.length} 条）`)
} finally {
  rmSync(dir, { recursive: true, force: true })
}
