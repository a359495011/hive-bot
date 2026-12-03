// test-offline-fallback.mjs —— 断网兜底离线验证
// 覆盖：FAQ 命中 / 未命中给固定话术 / 规则转条目 / Bot 空回复时走兜底
// 用法: node tools/test-offline-fallback.mjs
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { answerLocally, rulesAsEntries, CANNED_REPLY } from '../src/host/offline-fallback.js'
import { BotStore } from '../src/host/store.js'
import { BotManager } from '../src/host/bots.js'

const faq = [
  { q: '这裤子加绒吗？厚不厚？', a: '有加绒加厚款和常规款可选。' },
  { q: '发什么快递？包邮吗？', a: '包邮，含运费险与极速退款。' },
  { q: '掉了颜色能机洗吗', a: '正常洗涤不掉色，按水洗标机洗或手洗。' },
]

console.log('=== 1) FAQ 命中 ===')
const hit = answerLocally('这裤子加绒吗', faq)
console.log('matched=' + hit.matched + ' score=' + hit.score.toFixed(2) + ' → ' + hit.text)
const hitOk = hit.matched === true && hit.text === faq[0].a

console.log('\n=== 2) 未命中 → 固定话术（不编）===')
const miss = answerLocally('你们公司在哪个城市', faq)
console.log('matched=' + miss.matched + ' → ' + miss.text)
const missOk = miss.matched === false && miss.text === CANNED_REPLY

console.log('\n=== 3) 规则转条目 ===')
const entries = rulesAsEntries([
  { id: 'r1', industry: '通用', scene: '售后咨询', hookPattern: '问是否起球：给结论+翻面洗' },
  { bad: true },
])
console.log('条目数=' + entries.length + '  首条=' + JSON.stringify(entries[0]))
const rulesOk = entries.length === 1 && entries[0].a.includes('起球')

console.log('\n=== 4) Bot 空回复 → 走兜底（集成）===')
const home = mkdtempSync(join(tmpdir(), 'hive-offline-'))
const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
let createCount = 0
const ctx = {
  on: () => () => {},
  logger: () => log,
  agents: {
    create: async ({ sessionId, setup }) => {
      createCount += 1
      const agentCtx = { systemPrompt: { section: () => () => {} }, tools: { register: () => () => {} } }
      setup?.(agentCtx)
      // 关键：followup 不产生任何 assistant 文本，whenIdle 立刻完成 → 模拟"模型没回"
      return { agent: { ctx: agentCtx, sessionId, followup: () => {}, whenIdle: async () => {} }, dispose: async () => {} }
    },
  },
}
const store = new BotStore(home)
store.load()
const bots = new BotManager(ctx, store, { cwd: home, model: {} }, log)
bots.setOfflineFallback(question => {
  const answer = answerLocally(question, faq)
  return { text: answer.text, matched: answer.matched }
})
await bots.create({ name: '客服', instructions: 'x' })

const r1 = await bots.send({ botId: '客服', text: '这裤子加绒吗', timeoutMs: 5000 })
console.log('命中：reply=' + r1.reply + '  offline=' + r1.offline + '  reason=' + r1.fallbackReason)
const r2 = await bots.send({ botId: '客服', text: '你们公司在哪个城市', timeoutMs: 5000 })
console.log('未命中：reply=' + r2.reply + '  offline=' + r2.offline)
const sendOk = r1.offline === true && r1.reply === faq[0].a && r2.offline === true && r2.reply === CANNED_REPLY
console.log('会话重建次数（应 ≥1，说明空回复触发了重试）: ' + (createCount - 1))
const retryOk = createCount >= 2

rmSync(home, { recursive: true, force: true })
const ok = hitOk && missOk && rulesOk && sendOk && retryOk
console.log('\n结论: ' + (ok ? '✅ 四条断言全过（命中/兜底话术/规则映射/集成空回复）' : `❌ 失败 hit=${hitOk} miss=${missOk} rules=${rulesOk} send=${sendOk}`))
process.exit(ok ? 0 : 1)
