// 200 Bot 压力检查：不碰真实数据，只在临时目录造 200 个 Bot 与 20 个组，测加载与序列化。
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotStore } from '../src/host/store.js'

const N_BOTS = 200
const N_GROUPS = 20

const root = mkdtempSync(join(tmpdir(), 'hive-bench-'))
const hiveHome = join(root, 'hivebot')
mkdirSync(hiveHome, { recursive: true })

const bots = Array.from({ length: N_BOTS }, (_, i) => ({
  id: `bot-${i}`,
  name: `工蜂-${String(i + 1).padStart(3, '0')}`,
  instructions: '你是团队里的一名成员，负责自己的那一块，产物要有依据，边界不清就退回主管。',
  tags: [`团队-${String((i % N_GROUPS) + 1).padStart(2, '0')}`],
  allowedTools: ['hive_call', 'hive_group_post', 'hive_send'],
  createdAt: Date.now(),
  status: 'idle',
  online: true,
}))
const groups = Array.from({ length: N_GROUPS }, (_, i) => ({
  id: `group-${i}`,
  name: `团队-${String(i + 1).padStart(2, '0')}`,
  members: bots.slice(i * (N_BOTS / N_GROUPS), (i + 1) * (N_BOTS / N_GROUPS)).map(b => b.name),
  kind: 'group',
}))

const file = join(hiveHome, 'bots.json')
writeFileSync(file, JSON.stringify({ version: 1, bots, groups }, null, 2))
const bytes = statSync(file).size

const t0 = performance.now()
const store = new BotStore(root)
store.load()
const loadMs = performance.now() - t0

const t1 = performance.now()
const payload = JSON.stringify(bots.map(b => ({ name: b.name, id: b.id, tags: b.tags, status: 'idle', pending: 0, inflight: 0 })))
const serMs = performance.now() - t1

console.log(`bots=${N_BOTS} groups=${N_GROUPS}`)
console.log(`状态文件：${(bytes / 1024).toFixed(1)} KB`)
console.log(`load()：${loadMs.toFixed(1)} ms`)
console.log(`status 序列化：${serMs.toFixed(2)} ms，载荷 ${(payload.length / 1024).toFixed(1)} KB`)
console.log(`内存 bots=${store.state.bots.length} groups=${store.state.groups.length}`)
store.dispose()

const budget = { loadMs: 300, serMs: 20, payloadKb: 120 }
const pass = loadMs < budget.loadMs && serMs < budget.serMs && payload.length / 1024 < budget.payloadKb
console.log(pass ? '\n200 Bot：通过（加载/序列化/载荷都在预算内）' : '\n200 Bot：超预算，需要优化')
process.exit(pass ? 0 : 1)
