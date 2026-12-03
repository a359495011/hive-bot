// 账本：追加/尾部/隔离/断裂修复/归档。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { LedgerStore } from '../src/host/ledger.js'

const root = mkdtempSync(join(tmpdir(), 'hive-ledger-'))
let pass = 0
const ok = (name, fn) => { fn(); pass += 1; console.log(`✅ ${name}`) }

try {
  const ledger = new LedgerStore(root)

  ok('追加三条，seq 连续', () => {
    ledger.append('g1', { type: 'message', id: 'm1', text: '一' })
    ledger.append('g1', { type: 'message', id: 'm2', text: '二' })
    ledger.append('g1', { type: 'delivery', messageId: 'm2', state: 'settled' })
    const all = ledger.readAll('g1')
    assert.deepEqual(all.map(item => item.seq), [1, 2, 3])
  })

  ok('尾部读取只取最近 N 条', () => {
    const tail = ledger.readTail('g1', 2)
    assert.deepEqual(tail.map(item => item.seq), [2, 3])
  })

  ok('按群隔离', () => {
    ledger.append('g2', { type: 'message', id: 'x', text: '另一群' })
    assert.equal(ledger.readAll('g1').length, 3)
    assert.equal(ledger.readAll('g2').length, 1)
  })

  ok('半行被跳过，repair 截断后继续写', () => {
    const file = ledger.fileOf('g1')
    writeFileSync(file, '{"v":1,"seq":4,"type":"mess', { flag: 'a' })   // 截断的半行
    assert.equal(ledger.readAll('g1').length, 3, '半行不应被读成事件')
    const cut = ledger.repair('g1')
    assert.ok(cut >= 0)
    const next = ledger.append('g1', { type: 'message', id: 'm5', text: '五' })
    const seqs = ledger.readAll('g1').map(item => item.seq)
    assert.equal(new Set(seqs).size, seqs.length, `seq 不应重复：${seqs.join(',')}`)
    assert.ok(next.seq > 0)
  })

  ok('归档把文件移走', () => {
    const target = ledger.archive('g2', join(root, 'archive'))
    assert.ok(target && existsSync(target))
    assert.equal(existsSync(ledger.fileOf('g2')), false)
  })

  console.log(`\n账本：${pass}/5 通过`)
} finally {
  try { rmSync(root, { recursive: true, force: true }) } catch { /* 清理失败忽略 */ }
}
