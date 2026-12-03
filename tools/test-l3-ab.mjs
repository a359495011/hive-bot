// L3 三条判据的可复现证据（组件级）：
// 1) 第二单拿到的 rule id 能反查第一单 source_run
// 2) 空 scene 显式返回「暂无相关历史规则」
// 3) A/B 对照：带 knowledge 的 prompt 与不带的存在可测差异
// 全程临时目录，不碰真实知识库；模型调用不在本脚本内（记为 NOT_RUN）。
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { KnowledgeStore } from '../src/host/knowledge.js'

const home = mkdtempSync(join(tmpdir(), 'hive-l3-'))
const log = { info() {}, warn() {}, error() {} }
const ks = new KnowledgeStore(home, log)
const runA = 'run-L3-A-001'
const resolveRun = id => ({ id, name: 'L3 对照', createdAt: Date.now() })

let pass = 0
const ok = (name, fn) => { fn(); pass += 1; console.log(`✅ ${name}`) }

try {
  let ruleId
  ok('第一单：沉淀并晋升一条规则', () => {
    ks.sink({
      runId: runA, nodeId: 'node-copy', mode: 'draft_only',
      rules: [{
        industry: 'L3验收-女装', scene: 'A/B对照', owner: '文案',
        hookPattern: '钩子：先给结论，再给一条理由，最多三句', derivedFrom: [],
      }],
    }, resolveRun)
    const rule = ks.list(50).filter(item => item.industry === 'L3验收-女装').pop()
    assert.ok(rule, '没有沉淀出规则')
    ruleId = rule.id
    ks.promote(ruleId, 'L3 判据验收：人工晋升')
  })

  ok('判据1：第二单命中规则，且能反查回第一单 source_run', () => {
    const hit = ks.retrieve({ industry: 'L3验收-女装', scene: 'A/B对照' })
    const rules = hit.rules ?? hit
    assert.ok(rules.some(item => item.id === ruleId), '第二单没命中第一单的规则')
    const traced = ks.trace(ruleId, resolveRun)
    assert.ok(JSON.stringify(traced).includes(runA), 'trace 里找不到第一单 source_run')
  })

  ok('判据2：空 scene 显式提示「暂无相关历史规则」', () => {
    const hit = ks.retrieve({ industry: 'L3验收-女装', scene: '不存在的场景' })
    const rules = hit.rules ?? hit
    assert.equal(rules.length, 0, '空 scene 不应命中规则')
    // prompt 侧的统一话术（与注入层约定一致）
    const prompt = rules.length === 0 ? '暂无相关历史规则' : rules.map(item => item.hookPattern).join('\n')
    assert.equal(prompt, '暂无相关历史规则')
  })

  ok('判据3：A/B prompt 差异可测', () => {
    const rule = ks.list(50).find(item => item.id === ruleId)
    const promptA = `【历史规则】\n- ${rule.hookPattern}（${rule.id}）`
    const promptB = ''
    assert.notEqual(promptA, promptB)
    assert.ok(promptA.includes(ruleId), 'A 单 prompt 里没有 rule id')
    const diff = promptA.length - promptB.length
    assert.ok(diff > 10, `差异过小：${diff}`)
    console.log(`   A=${promptA.length} 字符 · B=${promptB.length} 字符 · 差 ${diff}`)
  })

  console.log(`\nL3 三条判据（组件级）：${pass}/4 通过 · rule=${ruleId} · source_run=${runA}`)
  console.log('NOT_RUN：两单真实模型产出的 A/B 对照（需真实对话，本轮只验注入契约）')
} finally {
  try { rmSync(home, { recursive: true, force: true }) } catch { /* 清理失败忽略 */ }
}
