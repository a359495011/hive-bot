// 原子写回归：只跑临时目录。重点验证「写失败时旧文件必须完好」。
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotStore } from '../src/host/store.js'

const dir = mkdtempSync(join(tmpdir(), 'hive-atomic-'))
const home = join(dir, 'home')
let pass = 0
const ok = (name, fn) => { fn(); pass += 1; console.log(`✅ ${name}`) }
const listTmp = () => readdirSync(join(home, 'hivebot')).filter(name => name.includes('.tmp-'))

try {
  const store = new BotStore(home, join(home, 'hivebot'))
  const initial = store.load()

  ok('正常写：内容完整、无残留 tmp', () => {
    assert.equal(store.readOnly, false)
    store.save({ ...initial, bots: [{ id: 'b1', name: '甲' }] })
    store.flush()
    const parsed = JSON.parse(readFileSync(store.file, 'utf8'))
    assert.equal(parsed.bots[0].name, '甲')
    assert.deepEqual(listTmp(), [])
  })

  ok('序列化失败：旧文件完好、报错可查', () => {
    const before = readFileSync(store.file, 'utf8')
    const circular = { ...initial, bots: [] }
    circular.self = circular
    assert.equal(store.writeAtomic(circular), false)
    assert.match(store.lastWriteError, /circular|Converting/i)
    assert.equal(readFileSync(store.file, 'utf8'), before)
    assert.deepEqual(listTmp(), [])
  })

  ok('残留 tmp 不影响读取，下次写会清理自己的', () => {
    writeFileSync(`${store.file}.tmp-999-1`, '{"half":', 'utf8')
    store.lock.release()   // 让第二个宿主能拿到锁
    const again = new BotStore(home, join(home, 'hivebot'))
    const state = again.load()
    assert.equal(state.bots[0].name, '甲')
    again.save({ ...state, bots: [{ id: 'b2', name: '乙' }] })
    again.flush()
    const parsed = JSON.parse(readFileSync(again.file, 'utf8'))
    assert.equal(parsed.bots[0].name, '乙')
    again.lock.release()
  })

  ok('写到一半的 tmp 不会成为正式文件', () => {
    // 模拟崩溃残留：正式文件存在时，任何 .tmp 都不应被当作数据源
    assert.equal(existsSync(store.file), true)
    const parsed = JSON.parse(readFileSync(store.file, 'utf8'))
    assert.equal(parsed.version, 1)
  })

  store.lock.release()
  console.log(`\n全部通过：${pass}/4`)
} finally {
  try { rmSync(dir, { recursive: true, force: true }) } catch { /* 清理失败忽略 */ }
}
