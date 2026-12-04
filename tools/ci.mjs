// 本地 CI 门禁：跑全部 test-*.mjs，任一失败即退出码 1。
// 用法: node tools/ci.mjs
import { readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const dir = 'tools'
const tests = readdirSync(dir).filter(name => /^test-.*\.mjs$/.test(name)).sort()
if (tests.length === 0) {
  console.error('没有找到任何测试')
  process.exit(1)
}

let failed = 0
const failures = []
for (const name of tests) {
  const result = spawnSync(process.execPath, [join(dir, name)], { encoding: 'utf8' })
  if (result.status === 0) {
    console.log(`✅ ${name}`)
  } else {
    failed += 1
    failures.push(name)
    console.error(`❌ ${name}`)
    const tail = String(result.stderr ?? '').trim().split('\n').slice(-6).join('\n')
    if (tail !== '') console.error(tail)
  }
}

console.log(`\nCI: ${tests.length - failed}/${tests.length} 通过`)
if (failed > 0) {
  console.error('失败：' + failures.join(', '))
  process.exit(1)
}
