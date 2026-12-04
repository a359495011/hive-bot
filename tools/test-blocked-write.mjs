// 静默丢弃是不可接受的：只读实例被要求写入时，必须留痕 + 通知上层。
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotStore } from '../src/host/store.js'

const root = mkdtempSync(join(tmpdir(), 'hive-blocked-'))
const first = new BotStore(root)
first.load()
assert.equal(first.readOnly, false, '第一个实例应拿到写锁')

const seen = []
const second = new BotStore(root, join(root, 'hivebot'), { onBlocked: reason => seen.push(reason) })
second.load()
assert.equal(second.readOnly, true, '第二个实例应为只读')
second.save({ bots: [] })
assert.equal(seen.length, 1, '写入被拒必须通知上层一次')
assert.equal(typeof seen[0], 'string')
assert.ok(seen[0].length > 0, '原因不能是空字符串')
assert.equal(typeof second.lastWriteBlocked, 'string')
console.log('✅ 只读写入：留痕 + 通知上层，原因=' + seen[0])

second.flush()
assert.equal(seen.length, 2, 'flush 被拒同样要通知')
console.log('✅ flush 被拒也通知')

first.dispose()
const third = new BotStore(root, join(root, 'hivebot'), { onBlocked: () => {} })
third.load()
assert.equal(third.readOnly, false, '前一个释放后应能写')
console.log('✅ 释放后恢复可写')
third.dispose()

console.log('\n静默丢弃：3/3 通过')
