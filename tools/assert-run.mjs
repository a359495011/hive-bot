// assert-run.mjs — 对工作流运行做状态断言（不信报告，只信持久化状态）
//
// 用法:
//   node tools/assert-run.mjs                 扫描最近 20 次运行（门禁用）
//   node tools/assert-run.mjs <runId>         只断言某一次
//   node tools/assert-run.mjs <runId> --expect-fail   额外断言失败已传播
//
// 退出码: 0 全过 / 1 有断言失败 / 2 用法或数据错误
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const scanLimit = 20
const args = process.argv.slice(2)
const runId = args.find(a => !a.startsWith('--'))
const expectFail = args.includes('--expect-fail')

const file = join(homedir(), '.dsh', 'hivebot', 'bots.json')
const state = JSON.parse(readFileSync(file, 'utf8'))
const allRuns = state.workflows?.runs ?? []

if (allRuns.length === 0) {
  console.error('没有任何运行记录，无法断言')
  process.exit(2)
}

let targets
if (runId !== undefined) {
  const found = allRuns.find(entry => entry.id === runId)
  if (found === undefined) {
    console.error(`找不到运行: ${runId}`)
    process.exit(2)
  }
  targets = [found]
} else {
  targets = [...allRuns].slice(-scanLimit)
}

/** 四条通用不变量：返回失败消息数组 */
function checkRun(run) {
  const failures = []
  const nodes = Object.values(run.nodes ?? {})
  const settled = nodes.filter(n => n.state === 'settled')
  const bad = nodes.filter(n => n.state === 'failed' || n.state === 'canceled')

  // 1. succeeded 的运行不能含 failed / canceled 节点（防谎报完成）
  if (run.state === 'succeeded' && bad.length > 0) {
    failures.push(`succeeded 但存在未成功节点: ${bad.map(n => `${n.id}:${n.state}`).join(', ')}`)
  }
  // 2. failed 的运行必须有失败/取消节点
  if (run.state === 'failed' && bad.length === 0) {
    failures.push('failed 但没有任何失败/取消的节点')
  }
  // 3. settled 节点必须有产出
  for (const node of settled) {
    if (typeof node.output !== 'string' || node.output.trim() === '') {
      failures.push(`节点 ${node.id} 标记 settled 但没有产出`)
    }
  }
  // 4. 被取消的节点必须写明原因
  for (const node of nodes.filter(n => n.state === 'canceled')) {
    if (typeof node.error !== 'string' || !node.error.includes('aborted-by')) {
      failures.push(`节点 ${node.id} 被取消但没有 aborted-by 原因`)
    }
  }
  // 专项：失败隔离
  if (expectFail) {
    if (run.state !== 'failed') failures.push(`期望 failed，实际 ${run.state}`)
    if (!nodes.some(n => n.state === 'failed')) failures.push('期望有 failed 节点')
    const canceled = nodes.filter(n => n.state === 'canceled')
    if (canceled.length === 0) failures.push('期望有下游节点被取消')
  }
  return failures
}

let red = 0
for (const run of targets) {
  const failures = checkRun(run)
  if (failures.length > 0) {
    red += 1
    console.error(`❌ ${run.id}（state=${run.state}）`)
    for (const message of failures) console.error('   - ' + message)
  }
}

if (red > 0) {
  console.error(`\n断言失败：${red}/${targets.length} 次运行有问题`)
  process.exit(1)
}
console.log(`✅ ${targets.length}/${targets.length} 次运行断言全过（最近 ${Math.min(scanLimit, allRuns.length)} 次中扫描）`)
process.exit(0)
