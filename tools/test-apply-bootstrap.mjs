// test-apply-bootstrap.mjs —— 端到端装配测试：真跑 apply()，验证空库自举与"非空不插手"
// 用法: node tools/test-apply-bootstrap.mjs
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const waited = ms => new Promise(r => setTimeout(r, ms))

function stubCtx(log) {
  return {
    logger: () => log,
    get: name => (name === 'agentDefaultModel'
      ? { currentSelection: () => ({ provider: 'stub', model: 'stub' }) }
      : undefined),
    root: { on: () => () => {} },
    on: () => () => {},
    inject: () => {},          // 离线不挂 webServer 路由
    effect: fn => fn(),
    tools: { register: def => def },
    agents: {
      create: async ({ sessionId, setup }) => {
        const agentCtx = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } }
        setup?.(agentCtx)
        return { agent: { ctx: agentCtx, sessionId, followup: () => {} }, dispose: async () => {} }
      },
    },
  }
}

async function runOnce(label, prefill) {
  const home = mkdtempSync(join(tmpdir(), 'hive-apply-'))
  process.env.DSH_HOME = home
  if (prefill) {
    const { BotStore } = await import('../src/host/store.js')
    const { BotManager } = await import('../src/host/bots.js')
    const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
    const store = new BotStore(home)
    store.load()
    console.log('  [观测] load 后 readOnly=' + store.readOnly + ' reason=' + String(store.lastWriteBlocked))
    const bots = new BotManager(stubCtx(log), store, { cwd: home, model: {} }, log)
    await bots.create({ name: prefill, instructions: 'x' })
    console.log('  [观测] 内存 bots=' + store.state.bots.length + ' file=' + store.file)
    store.flush()
    console.log('  [观测] flush 后 exists=' + existsSync(store.file) + ' 内容长度=' + (existsSync(store.file) ? readFileSync(store.file, 'utf8').length : -1))
    store.dispose()
    console.log('  [观测] dispose 后 exists=' + existsSync(store.file) + ' 内容长度=' + (existsSync(store.file) ? readFileSync(store.file, 'utf8').length : -1))
  }

  const logs = []
  const log = { info: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push('WARN ' + a.join(' ')), error: () => {}, debug: () => {} }
  const mod = await import('../index.js')
  mod.apply(stubCtx(log), { enabled: true })

  await waited(4200)   // 自举定时器是 3 秒

  const file = join(home, 'hivebot', 'bots.json')
  const state = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { bots: [] }
  const names = state.bots.map(b => b.name)
  const coord = state.bots.find(b => b.name === '工蜂')
  console.log(`--- ${label} ---`)
  console.log('botCount=' + state.bots.length + '  名字=' + names.join(',') + (names.length ? '' : '（空）'))
  console.log('日志: ' + (logs.filter(l => l.includes('自举')).join(' | ') || '（无自举日志）'))
  rmSync(home, { recursive: true, force: true })
  return { count: state.bots.length, names, coord }
}

console.log('=== A) 空库：apply() 应自举出「工蜂」===')
const a = await runOnce('空库', null)
const aOk = a.count === 1 && a.names[0] === '工蜂' && (a.coord?.allowedTools ?? []).includes('hive_bot_create')

console.log('\n=== B) 非空库：apply() 不得插手 ===')
const b = await runOnce('非空库', '既有成员')
const bOk = b.count === 1 && b.names[0] === '既有成员'

console.log('\n结论: ' + (aOk && bOk ? '✅ 装配级两条断言全过' : `❌ A=${aOk} B=${bOk}`))
process.exit(aOk && bOk ? 0 : 1)
