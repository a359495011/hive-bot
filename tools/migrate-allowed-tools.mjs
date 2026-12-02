// 迁移：给现存 Bot 补 allowedTools（上 A 之前必须先跑）
// 用法: node tools/migrate-allowed-tools.mjs [--dry]
//
// 原则：按实际能配的来，不一刀切。
// 现状：每 Bot 作用域内只注册了 hive_message 一个工具；其余 36 个是全局工具，
//       不受 canUse 管控（A 方案的已知边界）。所以这里只补 hive_message。
import { readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'

const dry = process.argv.includes('--dry')
const file = join(homedir(), '.dsh', 'hivebot', 'bots.json')

const state = JSON.parse(readFileSync(file, 'utf8'))
const bots = Array.isArray(state.bots) ? state.bots : []

console.log(`发现 ${bots.length} 个 Bot${dry ? '（dry run，不写盘）' : ''}`)

let changed = 0
for (const bot of bots) {
  if (Array.isArray(bot.allowedTools)) {
    console.log(`  跳过 ${bot.name}（已有 allowedTools: ${JSON.stringify(bot.allowedTools)}）`)
    continue
  }
  bot.allowedTools = ['hive_message']
  changed += 1
  console.log(`  补 ${bot.name} → ["hive_message"]`)
}

if (dry) {
  console.log(`\n将修改 ${changed} 个 Bot（未写盘）`)
  process.exit(0)
}

if (changed > 0) {
  const backup = file + '.bak-allowedtools-' + Date.now()
  copyFileSync(file, backup)
  writeFileSync(file, JSON.stringify(state, null, 2), 'utf8')
  console.log(`\n已写盘，备份: ${backup}`)
} else {
  console.log('\n无需改动')
}
