// 建人预检：白名单只允许真实注册过的工具，绝不写 hive_message（不存在）。
import assert from 'node:assert/strict'
import { usableTools, KNOWN_TOOLS } from '../src/host/org.js'

const tools = usableTools()
assert.ok(tools.length > 0, '至少要有可用工具')
assert.equal(tools.includes('hive_message'), false, '不存在 hive_message')
for (const name of tools) assert.ok(KNOWN_TOOLS.has(name), `未知工具混入：${name}`)
console.log('✅ 白名单工具全部存在：' + tools.join(', '))

const none = usableTools(['hive_message', 'not_exists'])
assert.equal(none.length, 0, '假工具应被全部过滤')
console.log('✅ 假工具被全部过滤（调用方据此拒绝建人）')

console.log('\n建人预检：2/2 通过')
