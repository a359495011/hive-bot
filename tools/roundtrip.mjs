// 往返测试：parse → normalize → normalizedToYaml → parse → normalize，两次 deepEqual
// 用法: node tools/roundtrip.mjs
import { normalizeDefinition, normalizedToYaml } from '../src/host/workflow.js'
import { parseYaml } from '../src/host/workflow-yaml.js'

const source = `
version: 0
name: 往返测试流
on_fail: abort
nodes:
  - id: pick
    bot: 选品
    priority: foreground
    prompt: |
      第一行
      第二行带冒号: 和 # 号
  - id: gate
    type: approval
    after: [pick]
    policy: compliance-gate
    decision_authority: human-only
    prompt: 请主公审批
  - id: copy
    bot: 文案
    after: [gate]
    knowledge:
      industry: 女装
      scene: 夏季上新
      limit: 2
    prompt: 只回两个字：文案
`

const resolveBot = name => (name === '选品' || name === '文案' ? { name } : undefined)

const first = normalizeDefinition(parseYaml(source))
if (first.errors.length > 0) {
  console.error('第一轮解析失败：', first.errors)
  process.exit(1)
}
const yaml2 = normalizedToYaml(first.definition)
const second = normalizeDefinition(parseYaml(yaml2))
if (second.errors.length > 0) {
  console.error('第二轮解析失败：', second.errors)
  console.error(yaml2)
  process.exit(1)
}

// 结构校验（normalize 只做语法，这里补 bot 存在性）
const deepEqual = (a, b) => JSON.stringify(sortKeys(a)) === JSON.stringify(sortKeys(b))
function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys)
  if (value !== null && typeof value === 'object') {
    const out = {}
    for (const key of Object.keys(value).sort()) out[key] = sortKeys(value[key])
    return out
  }
  return value
}

console.log('=== 字段清单对照 ===')
const nodeA = first.definition.nodes[0]
const nodeB = second.definition.nodes[0]
const keysA = Object.keys(nodeA).sort()
const keysB = Object.keys(nodeB).sort()
console.log('normalize 产出字段:', keysA.join(', '))
console.log('往返后字段      :', keysB.join(', '))
console.log('字段一致:', deepEqual(keysA, keysB) ? '✅' : `❌ 差异 ${JSON.stringify({ 少: keysA.filter(k => !keysB.includes(k)), 多: keysB.filter(k => !keysA.includes(k)) })}`)

console.log('\n=== 往返结构比较（parse→normalize 两次 deepEqual）===')
const same = deepEqual(first.definition, second.definition)
console.log(same ? '✅ 两次归一化结果完全一致' : '❌ 不一致')
if (!same) {
  console.log('--- 第一轮 ---')
  console.log(JSON.stringify(first.definition, null, 2))
  console.log('--- 第二轮 ---')
  console.log(JSON.stringify(second.definition, null, 2))
}

console.log('\n=== 关键字段是否被带走 ===')
for (const node of second.definition.nodes) {
  const bits = [`id=${node.id}`, `type=${node.type}`]
  if (node.policy !== undefined) bits.push(`policy=${node.policy}`)
  if (node.decisionAuthority !== undefined) bits.push(`authority=${node.decisionAuthority}`)
  if (node.knowledge !== undefined) bits.push(`knowledge=${node.knowledge.industry}/${node.knowledge.scene}/${node.knowledge.limit}`)
  if (node.after.length > 0) bits.push(`after=${node.after.join('+')}`)
  if (node.priority !== undefined) bits.push(`priority=${node.priority}`)
  console.log('  ' + bits.join('  '))
}
console.log('\n生成的第 2 版 YAML:\n' + yaml2)
process.exit(same ? 0 : 1)
