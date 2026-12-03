// run-all-tests.mjs — 本地门禁：串行跑测试脚本，任一失败即整体非零退出
// 用法: node tools/run-all-tests.mjs
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const cases = [
  {
    name: '出厂加固：越权拦截/空任务/坏配置/复盘报告',
    script: 'test-hardening.mjs',
    args: [],
  },
  {
    name: '编制包导入校验（包内 Bot 算存在）',
    script: 'assert-pack-import.mjs',
    args: [],
  },
  {
    name: 'YAML 往返（序列化可复原）',
    script: 'roundtrip.mjs',
    args: [],
  },
  {
    name: '运行状态不变量（防谎报完成）',
    script: 'assert-run.mjs',
    args: () => {
      // 取最近一次 succeeded 的运行做正样本；没有则跳过
      try {
        const state = JSON.parse(readFileSync(join(homedir(), '.dsh', 'hivebot', 'bots.json'), 'utf8'))
        const runs = state.workflows?.runs ?? []
        const ok = [...runs].reverse().find(run => run.state === 'succeeded')
        return ok === undefined ? null : [ok.id]
      } catch { return null }
    },
  },
  {
    // ⚠️ 需手工起单：本脚本不能自己起工作流（只能断言已有运行）
    name: '不被合并（⚠️ 需手工起单，断言最近一次并行运行）',
    script: 'assert-no-merge.mjs',
    args: () => {
      try {
        const state = JSON.parse(readFileSync(join(homedir(), '.dsh', 'hivebot', 'bots.json'), 'utf8'))
        const runs = state.workflows?.runs ?? []
        const parallel = [...runs].reverse().find(run => Object.keys(run.nodes ?? {}).length >= 2)
        return parallel === undefined ? null : [parallel.id]
      } catch { return null }
    },
  },
]

let failed = 0
let skipped = 0
for (const item of cases) {
  const args = typeof item.args === 'function' ? item.args() : item.args
  if (args === null) {
    console.log(`⏭  ${item.name}（无可用样本，跳过）`)
    skipped += 1
    continue
  }
  const file = join(process.cwd(), 'tools', item.script)
  if (!existsSync(file)) {
    console.log(`⏭  ${item.name}（脚本不存在: ${item.script}）`)
    skipped += 1
    continue
  }
  const result = spawnSync(process.execPath, [file, ...args], { stdio: 'inherit' })
  if (result.status !== 0) {
    console.error(`❌ ${item.name} 失败（exit=${result.status}）`)
    failed += 1
  } else {
    console.log(`✅ ${item.name}`)
  }
}

console.log('')
if (failed > 0) {
  console.error(`门禁失败：${failed} 项红，${skipped} 项跳过`)
  process.exit(1)
}
console.log(`门禁通过：${cases.length - skipped} 项绿，${skipped} 项跳过`)
process.exit(0)
