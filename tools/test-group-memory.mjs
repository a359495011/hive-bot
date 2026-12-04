// 群作用域记忆：每个群一份，成员共享。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../src/host/memory.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-gmem-'))
try {
  const memory = new MemoryStore(dir)
  memory.add({ scope: 'group', botId: 'group-abc', text: '这个群只做女装选品', source: '群 女装组', by: '主人' })
  memory.add({ scope: 'group', botId: 'group-abc', text: '交付期限 12 月 5 日', source: '群 女装组', by: '主人' })
  memory.add({ scope: 'group', botId: 'group-xyz', text: '另一个群的事', source: '群 B', by: '主人' })

  const file = join(dir, 'groups', 'group-abc', 'MEMORY.md')
  assert.ok(existsSync(file), '群记忆文件没生成')
  const entries = memory.read('group', 'group-abc')
  assert.equal(entries.length, 2)
  assert.equal(entries[0].text, '这个群只做女装选品')
  console.log('✅ 群记忆独立落盘，按群隔离')

  const other = memory.read('group', 'group-xyz')
  assert.equal(other.length, 1)
  assert.equal(other[0].text, '另一个群的事')
  console.log('✅ 两个群的记忆互不串')

  const tidy = memory.tidy('group', 'group-abc')
  assert.equal(tidy.kept, 2)
  console.log('✅ 群记忆可整理（tidy 接得上）')

  console.log('\n群记忆：3/3 通过')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
