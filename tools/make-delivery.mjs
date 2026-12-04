// 物理隔离交付：为每个客户准备一个交付目录（包 + 校验 + 安装话术 + 台账）。
// 用法: node tools/make-delivery.mjs 客户名
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const customer = String(process.argv[2] ?? '').trim()
if (customer === '') {
  console.error('用法: node tools/make-delivery.mjs 客户名')
  process.exit(1)
}

const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
const version = pkg.version
const tgzName = `hivebot-${version}.tgz`
const tgzPath = join('dist', tgzName)
if (!existsSync(tgzPath)) {
  console.error(`先打包：dist/${tgzName} 不存在。跑 pnpm pack --pack-destination dist 并改名。`)
  process.exit(1)
}

const buffer = readFileSync(tgzPath)
const sha256 = createHash('sha256').update(buffer).digest('hex')
const bytes = buffer.length

const stamp = new Date().toISOString().slice(0, 10).replace(/-/g, '')
const dir = join('dist', `交付-${customer}-${version}-${stamp}`)
mkdirSync(dir, { recursive: true })

copyFileSync(tgzPath, join(dir, tgzName))

writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
  version, file: tgzName, bytes, sha256, releasedAt: new Date().toISOString(), customer,
}, null, 2), 'utf8')

writeFileSync(join(dir, 'sha256.txt'), `${sha256}  ${tgzName}\n`, 'utf8')

const readme = `# HiveBot ${version} 安装说明（${customer}）

## 一、这个包是什么

DeepSeek Harness 的插件包，装完在 DSH 里多一个「HiveBot」入口。
数据和模型调用都在你自己电脑上，不上传任何内容。

## 二、安装（把下面整段复制给 DSH）

请帮我安装 HiveBot ${version}，按顺序执行，任一步失败就停下并回报原文，不要重试、不要跳过：

1. 定位 DSH 入口：在 DSH 安装目录的 runtime/cli/bin 下找 dsh.cmd，先回报完整路径。
2. 校验安装包：文件 ${tgzName}，应等于 ${bytes} 字节，SHA-256 应为 ${sha256}。
   校验不一致立即停止。
3. 安装（在 tgz 所在目录执行，把 <DSH> 换成第 1 步的路径）：
   "<DSH>\\plugin" --profile desktop add "<tgz 绝对路径>"
4. 关键校验（这一步不做插件会装了但不加载）：
   打开 %USERPROFILE%\\.dsh\\profiles\\desktop\\package.json，确认
   dsh.profile.bundles 数组里包含 "@local/hive-bot"；
   若没有，加进去（这是必须的登记项，只加 dependencies 不生效）。
5. 自检并贴原文：
   - 版本号 = ${version}
   - 安装目录下存在 index.js / ui.html / app.html
   - 依赖清单里 hive-bot 的写法不是 file:

## 三、装完之后

1. 重启 DSH
2. 左栏出现「HiveBot」团队树（最近 + 团队两段）
3. 对 DSH 说「调用 hive_hello」→ 应返回 brand=合衍智能
4. 对主脑说「建一个女装文案组」→ 建出 4 个岗位（组长/写手/口播/质检）+ 一个群

## 四、出问题怎么找我

把 DSH 对话里那几行报错原文贴给我，不要自己删文件重装。
`

writeFileSync(join(dir, '安装说明.md'), readme, 'utf8')

// 台账：每个客户的版本记录，只追加
const ledger = 'docs/交付台账.md'
const line = `| ${new Date().toISOString().slice(0, 10)} | ${customer} | ${version} | ${sha256.slice(0, 12)} | ${bytes} |\n`
if (!existsSync(ledger)) {
  writeFileSync(ledger, '# 交付台账\n\n| 日期 | 客户 | 版本 | sha256 前12 | 字节 |\n|---|---|---|---|---|\n' + line, 'utf8')
} else {
  writeFileSync(ledger, readFileSync(ledger, 'utf8') + line, 'utf8')
}

console.log(`✅ 交付目录：${dir}`)
console.log(`   ${tgzName}  ${bytes} B  ${sha256.slice(0, 12)}`)
console.log('   包含：包 / manifest / sha256.txt / 安装说明.md')
console.log(`   台账已追加：${ledger}`)
