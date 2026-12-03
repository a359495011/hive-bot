// 双进程模拟：A 持锁并写，B 后启动应只读。
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { BotStore } from '../src/host/store.js'

const role = process.argv[2]
const home = process.argv[3]
const store = new BotStore(home, join(home, 'hivebot'))
const state = store.load()
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

if (role === 'a') {
  state.bots = [{ id: 'bot-a', name: '甲' }]
  store.save(state)
  store.flush()
  writeFileSync(join(home, 'a.json'), JSON.stringify({ readOnly: store.readOnly, pid: process.pid }))
  await sleep(2500)
  store.lock.release()
  process.exit(0)
}

// B：应在只读模式；尝试写入必须失败
const readOnly = store.readOnly
state.bots = [...(state.bots ?? []), { id: 'bot-b', name: '乙' }]
store.save(state)
store.flush()
await sleep(300)
writeFileSync(join(home, 'b.json'), JSON.stringify({ readOnly, pid: process.pid }))
store.lock.release()
process.exit(0)
