// 极限探测：不同规模下加载、序列化、载荷、内存的变化，找拐点。
import { mkdirSync, mkdtempSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotStore } from '../src/host/store.js'

const SIZES = [200, 500, 1000, 2000, 5000]
const PER_TEAM = 10
const rows = []

for (const n of SIZES) {
  const root = mkdtempSync(join(tmpdir(), 'hive-ext-'))
  const hiveHome = join(root, 'hivebot')
  mkdirSync(hiveHome, { recursive: true })
  const teams = Math.ceil(n / PER_TEAM)
  const bots = Array.from({ length: n }, (_, i) => ({
    id: `b-${i}`,
    name: `工蜂-${i}`,
    instructions: '你是团队里的一名成员，负责自己的那一块，产物要有依据，边界不清就退回主管。'.repeat(2),
    tags: [`团队-${i % teams}`],
    allowedTools: ['hive_call', 'hive_group_post', 'hive_send'],
    status: 'idle',
    online: true,
  }))
  const groups = Array.from({ length: teams }, (_, t) => ({
    id: `g-${t}`,
    name: `团队-${t}`,
    members: bots.filter(b => b.tags[0] === `团队-${t}`).map(b => b.name),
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

  const heapMb = process.memoryUsage().heapUsed / 1024 / 1024
  rows.push({ n, teams, fileKb: bytes / 1024, loadMs, serMs, payloadKb: payload.length / 1024, heapMb })
  store.dispose()
}

const pad = (v, w) => String(v).padStart(w)
console.log('bots  teams  文件KB   load(ms)  ser(ms)  载荷KB  heapMB')
for (const r of rows) {
  console.log(`${pad(r.n, 4)}  ${pad(r.teams, 5)}  ${pad(r.fileKb.toFixed(1), 6)}  ${pad(r.loadMs.toFixed(1), 8)}  ${pad(r.serMs.toFixed(2), 7)}  ${pad(r.payloadKb.toFixed(1), 6)}  ${pad(r.heapMb.toFixed(1), 6)}`)
}

const BAD_LOAD = 1000
const bad = rows.filter(r => r.loadMs > BAD_LOAD)
console.log(bad.length === 0
  ? `\n全部 ${SIZES.at(-1)} 个以内，加载都 < ${BAD_LOAD}ms`
  : `\n拐点：${bad[0].n} 个 Bot 时加载 ${bad[0].loadMs.toFixed(0)}ms 超过 ${BAD_LOAD}ms`)
