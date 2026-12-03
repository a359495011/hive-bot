// test-distill.mjs —— 知识蒸馏离线验证
// 模拟 3 条冗长的历史记录 → 提炼成 1 条极简 FAQ → 旧记录软废弃、检索只剩新的
// 用法: node tools/test-distill.mjs
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { KnowledgeStore } from '../src/host/knowledge.js'

const home = mkdtempSync(join(tmpdir(), 'hive-distill-'))
const log = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} }
const store = new KnowledgeStore(home, log)

// —— 模拟 3 条冗长历史（真实场景里来自三次会话沉淀）——
const verbose = [
  '客户问加绒款会不会起球，我解释了面料成分、织法、洗涤方式、以及三次不同水温的实验结果，最后说不会起球但建议翻面洗。',
  '又有客户问同样的问题（起球），这次我补充了不同批次的差异、以及起球后的处理办法，说了大概六百字。',
  '第三个客户还是问起球，我把前两次的答案拼在一起，又加了买家评价截图里的说法，回答变得更长了。',
]
const ids = []
verbose.forEach((text, index) => {
  const id = `rule-run-hist-${index + 1}`
  store.state.rules.push({
    id,
    industry: '通用',
    scene: '售后咨询',
    owner: '客服',
    hookPattern: text,
    provenance: { sourceRun: `run-hist-${index + 1}`, sourceNode: 'answer', derivedFrom: [] },
    confidence: 'draft',
    result: null,
    createdAt: Date.now() + index,
  })
  ids.push(id)
})
store.save()
console.log('=== 初始 ===')
console.log('规则数 = ' + store.state.rules.length + '（全部未蒸馏）')
console.log('检索返回 = ' + store.retrieve({ industry: '通用', scene: '售后咨询' }).length + ' 条')

// —— 蒸馏：3 条 → 1 条 ——
const result = store.distill({
  industry: '通用',
  scene: '售后咨询',
  hookPattern: '问是否起球：答「正常穿着不起球，建议翻面机洗；若已起球，用毛球修剪器处理后再穿」。不再展开面料实验细节。',
  owner: '客服',
  fromRuleIds: ids,
  note: '三次同问答重复，合并为一条标准话术；细节移入内部备注',
})

console.log('\n=== 蒸馏后 ===')
console.log('新规则 id = ' + result.id)
console.log('废弃条数 = ' + result.superseded.length + '  现存有效 = ' + result.remaining)
const retrieved = store.retrieve({ industry: '通用', scene: '售后咨询' })
console.log('检索返回 = ' + retrieved.length + ' 条：' + retrieved.map(r => r.id).join(', '))
const persisted = JSON.parse(readFileSync(join(home, 'knowledge.json'), 'utf8'))
console.log('落盘规则数 = ' + persisted.rules.length + '（含已废弃，保留审计）')

const old = persisted.rules.filter(r => ids.includes(r.id))
const supersededOk = old.length === 3 && old.every(r => r.supersededBy === result.id)
const ok = result.superseded.length === 3
  && result.remaining === 1
  && retrieved.length === 1
  && retrieved[0].id === result.id
  && persisted.rules.length === 4
  && supersededOk

rmSync(home, { recursive: true, force: true })
console.log('\n结论: ' + (ok ? '✅ 蒸馏四条断言全过（提炼/软废弃/检索过滤/审计留痕）' : '❌ 断言失败'))
process.exit(ok ? 0 : 1)
