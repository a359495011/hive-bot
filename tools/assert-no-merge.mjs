// assert-no-merge.mjs — 断言一次并行运行「没有被合并」
//
// 用法:
//   node tools/assert-no-merge.mjs <runId>                    正向断言（应绿）
//   node tools/assert-no-merge.mjs <runId> --expect-merged    反向期望（同一份数据，应红）
//
// --expect-merged 只用于验证"断言真的在判，不是碰巧绿"。验完请勿留在默认路径里。
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const runId = process.argv.slice(2).find(a => !a.startsWith('--'))
const expectMerged = process.argv.includes('--expect-merged')
if (runId === undefined) {
  console.error('用法: node tools/assert-no-merge.mjs <runId> [--expect-merged]')
  process.exit(2)
}

const state = JSON.parse(readFileSync(join(homedir(), '.dsh', 'hivebot', 'bots.json'), 'utf8'))
const run = (state.workflows?.runs ?? []).find(entry => entry.id === runId)
if (run === undefined) { console.error(`找不到运行: ${runId}`); process.exit(2) }

const nodes = Object.values(run.nodes ?? {})
if (nodes.length < 2) { console.error(`节点数 ${nodes.length}，不是并行运行`); process.exit(2) }

const tasks = [...(state.queue ?? []), ...(state.history ?? []), ...(state.deliveries ?? [])]
const taskOf = node => tasks.find(t => t.messageId === node.messageId)

const configFails = []   // 验"配置"
const behaviorFails = [] // 验"行为"

for (const node of nodes) {
  if (node.state !== 'settled') { behaviorFails.push(`节点 ${node.id} 未 settled（${node.state}）`); continue }
  if (typeof node.output !== 'string' || node.output.trim() === '') behaviorFails.push(`节点 ${node.id} 没有产出`)
}

const outputs = nodes.map(n => (n.output ?? '').trim())
const uniqueOutputs = new Set(outputs.filter(o => o !== ''))
const outputsMerged = outputs.every(o => o !== '') && uniqueOutputs.size !== outputs.length
if (expectMerged ? !outputsMerged : outputsMerged) {
  behaviorFails.push(`产出重复判定不符期望（节点 ${outputs.length} 个，不同产出 ${uniqueOutputs.size} 种）实际=${JSON.stringify(outputs)}`)
}

for (const node of nodes) {
  // 审批节点不派发任务：它由人裁决，没有 messageId / 队列任务。
  // 这里只验它确实有裁决结果，不参与「任务未被合并」的断言。
  if (node.type === 'approval') {
    if (node.approvalDecision === undefined && node.state === 'settled') {
      configFails.push(`审批节点 ${node.id} 已 settled 但没有裁决记录（approvalDecision）`)
    }
    continue
  }
  const task = taskOf(node)
  if (task === undefined) { configFails.push(`节点 ${node.id} 找不到对应任务（messageId=${node.messageId}）`); continue }
  const bad = task.noMerge !== true || task.mergedFrom !== undefined
  if (expectMerged ? !bad : bad) {
    configFails.push(`节点 ${node.id} 合并配置不符期望：noMerge=${JSON.stringify(task.noMerge)} mergedFrom=${JSON.stringify(task.mergedFrom)}`)
  }
}

const ids = nodes.map(n => n.messageId).filter(id => typeof id === 'string')
const idsMerged = new Set(ids).size !== ids.length
if (expectMerged ? !idsMerged : idsMerged) {
  behaviorFails.push(`messageId 重复判定不符期望（${ids.length} 个节点，${new Set(ids).size} 种 id）实际=${JSON.stringify(ids)}`)
}

const total = configFails.length + behaviorFails.length
if (total > 0) {
  console.error(`❌ ${runId} 断言失败 ${total} 条${expectMerged ? '（反向模式）' : ''}：`)
  for (const m of configFails) console.error('   [配置断言] ' + m)
  for (const m of behaviorFails) console.error('   [行为断言] ' + m)
  process.exit(1)
}
console.log(`✅ ${runId}：${nodes.length} 个节点产出独立、noMerge=true、messageId 互不相同`)
process.exit(0)
