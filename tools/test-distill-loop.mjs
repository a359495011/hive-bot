// 蒸馏闭环验收：sink(draft) → promote(validated) → retrieve(命中) → trace(来源)。
// 全部在临时目录，不碰真实知识库。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { KnowledgeStore } from '../src/host/knowledge.js'

const home = mkdtempSync(join(tmpdir(), 'hive-kn-'))
const log = { info() {}, warn() {}, error() {} }
const store = new KnowledgeStore(home, log)
const runId = 'run-verify-001'
const resolveRun = id => ({ id, name: '验收-蒸馏闭环', nodes: [{ id: 'node-copy' }] })

let pass = 0
const ok = (name, fn) => { fn(); pass += 1; console.log(`✅ ${name}`) }

try {
  let ruleId
  let sunk
  ok('沉淀一条 draft 规则', () => {
    sunk = store.sink({
      runId, nodeId: 'node-copy', mode: 'draft_only',
      rules: [{
        industry: '验收-女装', scene: '蒸馏闭环', owner: '文案',
        hookPattern: '钩子：先给结论，再给一条理由，不超过三句', derivedFrom: ['run-verify-000'],
      }],
    }, resolveRun)
    const list = store.list(50).filter(rule => rule.industry === '验收-女装')
    if (list.length === 0) throw new Error('sink 后没有可检索的规则')
    ruleId = list[list.length - 1].id
    if (list[list.length - 1].confidence !== 'draft') throw new Error('新规则不是 draft')
  })

  ok('draft 不会被 retrieve 当成已验证命中', () => {
    const hit = store.retrieve({ industry: '验收-女装', scene: '蒸馏闭环' })
    const found = (hit.rules ?? hit).some(rule => rule.id === ruleId && rule.confidence === 'validated')
    if (found) throw new Error('draft 被当成 validated 返回')
  })

  ok('晋升后变 validated', () => {
    store.promote(ruleId, '验收：人工晋升')
    const rule = store.list(50).find(item => item.id === ruleId)
    if (!rule || rule.confidence !== 'validated') throw new Error('晋升未生效')
  })

  ok('同类任务能命中已验证规则', () => {
    const hit = store.retrieve({ industry: '验收-女装', scene: '蒸馏闭环' })
    const rules = hit.rules ?? hit
    if (!rules.some(rule => rule.id === ruleId)) throw new Error('晋升后检索不到')
  })

  ok('能反查来源', () => {
    const traced = store.trace(ruleId, resolveRun)
    const text = JSON.stringify(traced)
    if (!text.includes(runId)) throw new Error('trace 里没有来源 runId')
  })

  console.log(`\n蒸馏闭环：${pass}/5 通过 · ruleId=${ruleId}`)
} finally {
  try { rmSync(home, { recursive: true, force: true }) } catch { /* 清理失败忽略 */ }
}
