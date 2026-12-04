// 原子写：落盘内容正确，且不留下临时文件。
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeFileAtomic } from '../src/host/atomic.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-atomic-'))
const file = join(dir, 'a.json')

writeFileAtomic(file, '{"v":1}')
assert.equal(readFileSync(file, 'utf8'), '{"v":1}')
console.log('✅ 写入内容正确')

writeFileAtomic(file, '{"v":2}')
assert.equal(readFileSync(file, 'utf8'), '{"v":2}')
console.log('✅ 覆盖写入正确（旧文件被整体替换）')

const leftovers = readdirSync(dir).filter(name => name.includes('.tmp-'))
assert.deepEqual(leftovers, [])
console.log('✅ 没有残留临时文件')

const nested = join(dir, 'deep', 'b.txt')
writeFileAtomic(nested, 'x')
assert.equal(readFileSync(nested, 'utf8'), 'x')
console.log('✅ 自动建父目录')

console.log('\n原子写：4/4 通过')
