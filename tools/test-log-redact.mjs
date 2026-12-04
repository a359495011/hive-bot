// 日志脱敏：路径、用户名、密钥样式不得出现在运行时日志里。
import assert from 'node:assert/strict'
import { redact, redactLogger } from '../src/host/log-redact.js'

assert.equal(redact('读取失败：C:\\Users\\Administrator\\.dsh\\hivebot\\bots.json'), '读取失败：<path>')
assert.equal(redact('打开 /Users/alice/.dsh/x'), '打开 <path>')
assert.equal(redact('key=sk-abcdef1234567890'), 'key=<key>')
assert.equal(redact('hello 普通文本'), 'hello 普通文本')
assert.equal(redact(42), 42)
console.log('✅ 路径/密钥/普通文本处理正确')

const seen = []
const fake = { info: (...a) => seen.push(a), warn: (...a) => seen.push(a), error: () => {}, debug: () => {}, trace: () => {} }
const log = redactLogger(fake)
log.info('目录 %s 不存在', 'D:\\secret\\dir')
assert.equal(seen[0][1], '<path>')
assert.equal(seen[0][0], '目录 %s 不存在')
console.log('✅ logger 包装只改字符串参数')

const broken = { info: () => { throw new Error('logger down') }, warn: () => {}, error: () => {}, debug: () => {}, trace: () => {} }
const safe = redactLogger(broken)
safe.info('x')
console.log('✅ 日志失败不影响主流程')

console.log('\n日志脱敏：3/3 通过')
