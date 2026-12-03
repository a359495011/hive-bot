// 多租户隔离验收：两条业务线各自一个 HIVE_DATA_DIR，物理文件与锁都必须独立。
// 只跑临时目录，不碰真实数据。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync, statSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotStore } from '../src/host/store.js'
import { MemoryStore } from '../src/host/memory.js'

const root = mkdtempSync(join(tmpdir(), 'hive-tenant-'))
const tenant = name => {
  const home = join(root, name)
  const hive = join(home, 'hivebot')
  return { name, home, hive, store: new BotStore(home, hive), memory: new MemoryStore(join(hive, 'memory')) }
}

let pass = 0
const ok = (name, fn) => { fn(); pass += 1; console.log(`✅ ${name}`) }
const readAll = dir => {
  const out = []
  const walk = d => {
    for (const entry of readdirSync(d)) {
      const full = join(d, entry)
      if (statSync(full).isDirectory()) walk(full)
      else out.push({ file: full, text: readFileSync(full, 'utf8') })
    }
  }
  walk(dir)
  return out
}

try {
  const a = tenant('tenant-a')
  const b = tenant('tenant-b')

  ok('两条线各自拿到锁', () => {
    a.store.load(); b.store.load()
    assert.equal(a.store.readOnly, false)
    assert.equal(b.store.readOnly, false)
    assert.ok(existsSync(join(a.hive, 'state.lock')))
    assert.ok(existsSync(join(b.hive, 'state.lock')))
    const la = JSON.parse(readFileSync(join(a.hive, 'state.lock'), 'utf8'))
    const lb = JSON.parse(readFileSync(join(b.hive, 'state.lock'), 'utf8'))
    assert.notEqual(la.token, lb.token)
  })

  ok('各自写入自己的团队与消息', () => {
    for (const [t, tag] of [[a, '女装'], [b, '餐饮']]) {
      const state = t.store.state
      state.bots = [{ id: `bot-${tag}`, name: `${tag}-客服`, instructions: `${tag}业务线` }]
      state.groups = [{ id: `group-${tag}`, name: `${tag}群`, members: [`bot-${tag}`], createdAt: Date.now() }]
      state.messages = [{ id: `msg-${tag}`, groupId: `group-${tag}`, text: `${tag}线消息`, from: { kind: 'human' }, createdAt: Date.now() }]
      t.store.save(state)
      t.store.flush()
      t.memory.add({ scope: 'team', text: `${tag}线知识：只属于${tag}`, by: '验收' })
    }
  })

  ok('物理隔离：A 的文件里没有 B 的内容，反之亦然', () => {
    const filesA = readAll(a.hive)
    const filesB = readAll(b.hive)
    for (const item of filesA) assert.ok(!item.text.includes('餐饮'), `A 线混入 B 内容：${item.file}`)
    for (const item of filesB) assert.ok(!item.text.includes('女装'), `B 线混入 A 内容：${item.file}`)
    assert.ok(filesA.some(item => item.text.includes('女装')))
    assert.ok(filesB.some(item => item.text.includes('餐饮')))
  })

  ok('两套目录互不覆盖，文件清单各自独立', () => {
    const listA = readdirSync(a.hive).sort()
    const listB = readdirSync(b.hive).sort()
    assert.deepEqual(listA, listB) // 结构相同
    const lockA = statSync(join(a.hive, 'state.lock')).mtimeMs
    const lockB = statSync(join(b.hive, 'state.lock')).mtimeMs
    assert.ok(lockA > 0 && lockB > 0)
  })

  ok('同目录起第二个实例 → 只读', () => {
    const second = new BotStore(a.home, a.hive)
    second.load()
    assert.equal(second.readOnly, true)
    second.save({ ...a.store.state, bots: [] })
    second.flush()
    const parsed = JSON.parse(readFileSync(join(a.hive, 'bots.json'), 'utf8'))
    assert.equal(parsed.bots[0].name, '女装-客服')
  })

  a.store.lock.release(); b.store.lock.release()
  console.log(`\n多租户隔离：${pass}/5 通过`)
  console.log(`目录 A：${a.hive}`)
  console.log(`目录 B：${b.hive}`)
} finally {
  try { rmSync(root, { recursive: true, force: true }) } catch { /* 清理失败忽略 */ }
}
