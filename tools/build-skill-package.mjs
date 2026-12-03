// build-skill-package.mjs —— 打"工蜂 Skill 安装包"（DSH 之上，不含业务数据）
//
// 产出：dist/hive-bot-skill-<ver>.zip
// 内容白名单：引擎 + skill + 安装脚本 + 少量文档
// 明确排除：packs/（编制包）、assets/（业务数据）、market/（分发索引）、tools/（开发工具）、node_modules
//
// 用法: node tools/build-skill-package.mjs
import { cpSync, mkdirSync, rmSync, writeFileSync, readdirSync, statSync, readFileSync } from 'node:fs'
import { join, relative, dirname } from 'node:path'
import { createHash } from 'node:crypto'

const root = process.cwd()
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const ver = pkg.version
const stage = join(root, 'dist', `hive-bot-skill-${ver}`)
const zip = join(root, 'dist', `hive-bot-skill-${ver}.zip`)

rmSync(stage, { recursive: true, force: true })
rmSync(zip, { force: true })
mkdirSync(stage, { recursive: true })

const files = [
  'index.js', 'client.js', 'cordis.patch.yml', 'package.json', 'icon.svg',
  'LICENSE', 'NOTICE',
]
const dirs = ['src', 'locale', 'delivery', 'market', 'packs']
const docs = ['INSTALL.md', 'TROUBLESHOOTING.md']

for (const f of files) {
  try { cpSync(join(root, f), join(stage, f)) } catch { console.warn(`跳过缺失文件: ${f}`) }
}
for (const d of dirs) cpSync(join(root, d), join(stage, d), { recursive: true })
mkdirSync(join(stage, 'docs'), { recursive: true })
for (const d of docs) {
  try { cpSync(join(root, 'docs', d), join(stage, 'docs', d)) } catch { console.warn(`跳过缺失文档: ${d}`) }
}
// SKILL.md 放包根（用户把整个 hive-bot/ 放进 .agents/skills/ 才生效）
cpSync(join(root, 'skills', 'hive-bot', 'SKILL.md'), join(stage, 'SKILL.md'))

// —— 安装脚本（Windows）——
writeFileSync(join(stage, 'install.ps1'), '\uFEFF' + `# 工蜂 Skill 安装检查（DSH 之上，不独立运行）
# 用法: powershell -ExecutionPolicy Bypass -File install.ps1 [-Install] [-Profile <名字>]
param([switch]$Install, [string]$Profile = '')
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
"包目录: $here"

# 1) 找 DSH（先看 PATH，再看常见安装位）
$dsh = $null
$onPath = Get-Command dsh -ErrorAction SilentlyContinue
if ($onPath) { $dsh = $onPath.Source }
if (-not $dsh) {
  $dshCandidates = @(
    (Join-Path $env:LOCALAPPDATA 'Programs\\DeepSeek Harness\\DeepSeek Harness.exe'),
    'D:\\deepseek\\DeepSeek Harness.exe'
  )
  $dsh = $dshCandidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
}
if (-not $dsh) {
  "❌ 没找到 DeepSeek Harness。工蜂是 DSH 插件，必须先装 DSH：https://deepseek.com/harness/"
  exit 2
}
"✅ DSH: $dsh"

# 2) 找 profile（不写死 desktop：优先 -Profile，其次 desktop，其次唯一存在的 profile）
$home_ = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profilesRoot = Join-Path $home_ 'profiles'
if (-not (Test-Path -LiteralPath $profilesRoot)) {
  "❌ 没找到 profiles 目录: $profilesRoot（先启动一次 DSH 让它生成）"
  exit 3
}
$available = @(Get-ChildItem -LiteralPath $profilesRoot -Directory | Select-Object -ExpandProperty Name)
$chosen = ''
if ($Profile -ne '') { $chosen = $Profile }
elseif ($available -contains 'desktop') { $chosen = 'desktop' }
elseif ($available.Count -eq 1) { $chosen = $available[0] }
if ($chosen -eq '' -or -not ($available -contains $chosen)) {
  "❌ 选不出 profile。可用：$($available -join ', ')；请用 -Profile <名字> 指定"
  exit 3
}
$profileDir = Join-Path $profilesRoot $chosen
"✅ profile: $chosen（$profileDir）"

if (-not $Install) {
  ""
  "这是检查模式。要真正安装，加 -Install 参数，或按下面手动做："
  "  1) 打开 DSH → 插件 → 添加插件 → 安装第三方插件"
  "  2) 包名或地址粘贴：$here"
  "  3) 安装源保持默认 → 安装 → 立即启用 → 重启"
  "  4) 重启后问 agent：调用 hive_hello，确认 ok:true"
  exit 0
}

# 3) 安装 = 先做快照（可回滚），再把本目录作为本地包加进 profile
$backupDir = Join-Path $home_ ("backups\\" + $chosen + "-factory-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$rollback = Join-Path $here 'delivery\\回滚.ps1'
if (Test-Path -LiteralPath $rollback) {
  "安装前先做快照：$backupDir"
  & $rollback -Profile $chosen -Backup $backupDir -Snapshot
  if ($LASTEXITCODE -ne 0) { "❌ 安装前快照失败，停止安装（没有快照就不动客户的 DSH）" ; exit 5 }
}
Push-Location $profileDir
try {
  & dsh plugin --profile $chosen add "file:$here"
  if ($LASTEXITCODE -ne 0) { "❌ 安装失败（exit=$LASTEXITCODE），把上面的输出原文贴出来" ; exit 4 }
} finally { Pop-Location }
"✅ 已加入 profile，请重启 DSH，然后调用 hive_hello 验证"
"   自检：powershell -ExecutionPolicy Bypass -File '$here\\delivery\\自检.ps1'"
"   回滚：powershell -ExecutionPolicy Bypass -File '$here\\delivery\\回滚.ps1' -Profile $chosen -Backup '$backupDir'"
`, 'utf8')

// —— 安装脚本（POSIX）——
writeFileSync(join(stage, 'install.sh'), `#!/bin/sh
# 工蜂 Skill 安装检查（DSH 之上，不独立运行）
set -e
here=$(cd "$(dirname "$0")" && pwd)
echo "包目录: $here"
home_dir="\${DSH_HOME:-$HOME/.dsh}"
profiles_root="\$home_dir/profiles"
if [ ! -d "\$profiles_root" ]; then
  echo "❌ 没找到 profiles 目录: \$profiles_root（先启动一次 DSH）"
  exit 3
fi
# 不写死 desktop：优先 \$1 之外的 --profile 参数 > desktop > 唯一存在的
chosen=""
for arg in "\$@"; do
  case "\$arg" in
    --profile=*) chosen="\${arg#--profile=}" ;;
  esac
done
if [ -z "\$chosen" ]; then
  if [ -d "\$profiles_root/desktop" ]; then chosen="desktop"
  else
    count=$(ls -1 "\$profiles_root" | wc -l | tr -d ' ')
    if [ "\$count" = "1" ]; then chosen=$(ls -1 "\$profiles_root"); fi
  fi
fi
if [ -z "\$chosen" ] || [ ! -d "\$profiles_root/\$chosen" ]; then
  echo "❌ 选不出 profile。可用：\$(ls -1 "\$profiles_root" | tr '\\n' ' ')；请用 --profile=<名字> 指定"
  exit 3
fi
profile="\$profiles_root/\$chosen"
echo "✅ profile: \$chosen（\$profile）"
if [ "\$1" = "--install" ]; then
  ( cd "\$profile" && dsh plugin --profile "\$chosen" add "file:\$here" )
  echo "✅ 已加入 profile，请重启 DSH，然后调用 hive_hello 验证"
else
  echo "检查模式。加 --install 真正安装，或在 DSH 界面里粘贴本目录。"
fi
`, 'utf8')

// —— 简版 README ——
writeFileSync(join(stage, 'README.md'), `# Hive 工蜂（Skill 安装包 v${ver}）

**这是 DSH 插件 + 技能，不是独立程序。** 前提：已安装 DeepSeek Harness。

## 装

Windows: \`powershell -ExecutionPolicy Bypass -File install.ps1\`（先看检查结果）
再 \`... -Install\` 真正安装；或直接在 DSH 界面粘贴本目录。

## 用

装好重启后，问 agent「调用 hive_hello」→ 应返回 \`ok:true\`。

## 装团队（编制包）

本包**不含任何编制包**。用 \`hive_team_import\` 导入你自己的 \`.hive-pack.json\`。

## 挂知识库

你自己的商品/FAQ 写成数据包，放客户机器本地，用 \`assets/\` 规范（见 docs/）。

## 排障

见 \`docs/TROUBLESHOOTING.md\` 与 \`SKILL.md\` 第五节。
`, 'utf8')

// —— 清单与纯净性自检 ——
function walk(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else out.push(full)
  }
  return out
}
const all = walk(stage)
const forbidden = all.filter(f => /\\(packs|assets|market|node_modules)(\\|$)/.test(f))
const tree = all.map(f => relative(stage, f).replace(/\\/g, '/')).sort()
writeFileSync(join(root, 'dist', `hive-bot-skill-${ver}.manifest.txt`), tree.join('\n') + '\n', 'utf8')

console.log(`暂存目录: ${stage}`)
console.log(`文件数: ${all.length}`)
console.log(`禁用路径命中: ${forbidden.length}（packs/assets/market/node_modules）`)
for (const f of tree) console.log('  ' + f)
if (forbidden.length > 0) { console.error('❌ 纯净性检查失败'); process.exit(1) }
console.log('✅ 纯净性通过')
