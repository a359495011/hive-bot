// test-coordinator.mjs —— 空壳自举断言：空库→建工蜂；非空→不动；重复→幂等
// 用法: node tools/test-coordinator.mjs
import { existsSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { BotStore } from '../src/host/store.js'
import { BotManager } from '../src/host/bots.js'
import { ensureCoordinator, COORDINATOR_NAME, COORDINATOR_TOOLS } from '../src/host/coordinator.js'

const tmpRoot = resolve(process.env.TEMP ?? '.', 'hive-coordinator-test')
const home = join(tmpRoot, 'home-a')
const home2 = join(tmpRoot, 'home-b')
if (existsSync(tmpRoot)) rmSync(tmpRoot, { recursive: true, force: true })

const logs = []
const log = { info: (...a) => logs.push(['info', a.join(' ')]), warn: (...a) => logs.push(['warn', a.join(' ')]), error: () => {}, debug: () => {} }
const ctx = {
  on: () => () => {},
  logger: () => log,
  agents: {
    create: async ({ sessionId, setup }) => {
      const agentCtx = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } }
      setup?.(agentCtx)
      return { agent: { ctx: agentCtx, sessionId, followup: () => {} }, dispose: async () => {} }
    },
  },
}

function makeBots(dir) {
  const store = new BotStore(dir)
  store.load()
  return { store, bots: new BotManager(ctx, store, { cwd: dir, model: { provider: '', model: '' } }, log) }
}

const a = makeBots(home)

console.log('=== 1) 空库自举 ===')
const first = await ensureCoordinator(a.bots, log)
console.log('result: ' + JSON.stringify(first))
const list1 = a.bots.list()
console.log('botCount=' + list1.length + '  name=' + list1[0]?.name)
const coord = a.bots.find(COORDINATOR_NAME)
console.log('白名单含 hive_bot_create: ' + (coord?.allowedTools ?? []).includes('hive_bot_create'))
console.log('白名单条数: ' + (coord?.allowedTools ?? []).length + ' / 期望 ' + COORDINATOR_TOOLS.length)

console.log('\n=== 2) 幂等 ===')
const second = await ensureCoordinator(a.bots, log)
console.log('result: ' + JSON.stringify(second) + '  botCount=' + a.bots.list().length)

console.log('\n=== 3) 非空库不插手 ===')
const b = makeBots(home2)
await b.bots.create({ name: '已有成员', instructions: 'x' })
const third = await ensureCoordinator(b.bots, log)
console.log('result: ' + JSON.stringify(third) + '  botCount=' + b.bots.list().length + '  成员=' + b.bots.list().map(x => x.name).join(','))

const ok = first.created === true
  && list1.length === 1
  && list1[0].name === COORDINATOR_NAME
  && (coord?.allowedTools ?? []).length === COORDINATOR_TOOLS.length
  && second.created === false
  && a.bots.list().length === 1
  && third.created === false
  && b.bots.list().length === 1

rmSync(tmpRoot, { recursive: true, force: true })
console.log('\n结论: ' + (ok ? '✅ 三条断言全过' : '❌ 断言失败'))
process.exit(ok ? 0 : 1)
