// 记忆整理接线：重复合并、退役进 retired.jsonl、pinned 保留。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MemoryStore } from '../src/host/memory.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-tidy-'))
try {
  const memory = new MemoryStore(dir)
  memory.add({ scope: 'own', botId: 'bot-a', text: '汇报先给结论，再给理由', source: 'review', by: '记忆官' })
  memory.add({ scope: 'own', botId: 'bot-a', text: '汇报先给结论 再给理由。', source: 'review', by: '记忆官' })
  memory.add({ scope: 'own', botId: 'bot-a', text: '[pin] 客户叫李姐', source: 'review', by: '记忆官' })

  const result = memory.tidy('own', 'bot-a', { maxEntries: 2 })
  assert.equal(result.retired, 1, `应退役 1 条，实际 ${result.retired}`)
  assert.equal(result.kept, 2)

  const left = memory.read('own', 'bot-a')
  assert.equal(left.length, 2)
  assert.ok(left.some(item => item.text.includes('[pin]')), 'pinned 必须留下')

  const retiredFile = join(dir, 'retired.jsonl')
  assert.ok(existsSync(retiredFile), 'retired.jsonl 没生成')
  const retired = readFileSync(retiredFile, 'utf8').trim().split('\n')
  assert.equal(retired.length, 1)
  assert.equal(JSON.parse(retired[0]).reason, 'duplicate')
  console.log('✅ 合并 1 条 → 落盘 2 条 + retired 1 条')

  const again = memory.tidy('own', 'bot-a')
  assert.equal(again.retired, 0, '重复整理不应再产生退役')
  console.log('✅ 幂等：再整理不产生新退役')

  console.log('\n记忆整理接线：2/2 通过')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
