// 崩溃恢复：客户断电后真正撞上的是「半截文件」与「残留临时文件」。
// 这里不测"写到一半崩"，测"崩完的现场能不能打开"。
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BotStore } from '../src/host/store.js'

const makeHome = () => {
  const root = mkdtempSync(join(tmpdir(), 'hive-crash-'))
  mkdirSync(join(root, 'hivebot'), { recursive: true })
  return root
}

// 1) 半截 JSON：不能崩，要回到空态并保留坏文件备查
{
  const home = makeHome()
  writeFileSync(join(home, 'hivebot', 'bots.json'), '{"bots": [{"name": "半截')
  const store = new BotStore(home)
  store.load()
  assert.deepEqual(store.state.bots, [], '坏文件应回到空态而不是抛错')
  const backups = readdirSync(join(home, 'hivebot')).filter(name => name.includes('broken') || name.includes('.bad'))
  assert.ok(backups.length > 0, '坏文件应被改名留存，便于事后取证')
  console.log('✅ 半截 JSON：回到空态 + 保留坏文件')
  store.dispose()
}

// 2) 残留临时文件：不能影响正常读取
{
  const home = makeHome()
  writeFileSync(join(home, 'hivebot', 'bots.json'), JSON.stringify({ version: 1, bots: [{ id: 'b1', name: '老王', instructions: 'x' }] }))
  writeFileSync(join(home, 'hivebot', 'bots.json.tmp-999-123'), '{"half')
  const store = new BotStore(home)
  store.load()
  assert.equal(store.state.bots.length, 1, '残留 tmp 不该影响读取')
  assert.equal(store.state.bots[0].name, '老王')
  console.log('✅ 残留 .tmp：读取正常，数据完整')
  store.dispose()
}

// 3) 完全空目录：能起，不报错
{
  const home = makeHome()
  const store = new BotStore(home)
  store.load()
  assert.deepEqual(store.state.bots, [])
  console.log('✅ 空目录：正常起，不留写者锁')
  store.dispose()
  assert.equal(existsSync(join(home, 'hivebot', 'state.lock')), false, 'dispose 后应释放锁文件')
}

console.log('\n崩溃恢复：3/3 通过')
