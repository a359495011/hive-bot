// 写入压力：持续 save+flush，供崩溃测试在中途强杀。
import { join } from 'node:path'
import { BotStore } from '../src/host/store.js'

const home = process.argv[2]
const store = new BotStore(home, join(home, 'hivebot'))
const state = store.load()

for (let i = 0; i < 100000; i += 1) {
  state.bots = [{ id: 'bot-a', name: `甲-${i}` }, { id: 'bot-b', name: `乙-${i}` }]
  store.save(state)
  store.flush()
  await new Promise(resolve => setTimeout(resolve, 1))
}
