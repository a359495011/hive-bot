# 把本仓同步进某个 profile 的安装位置。
#
# 为什么不是 link：DSH 的模块解析只在 profile 目录内生效。用 pnpm 的
# `link:` 指向工作区外的目录时，Node 会按真实路径（D:\...\hive-bot）去解析，
# 于是 `import '@deepseek-ai/dsh-tools'` 直接 ERR_MODULE_NOT_FOUND。
# 装成 profile 内的真实目录即可正常解析（等价于从 npm 安装）。
#
# 用法：
#   powershell -File tools\sync-to-profile.ps1              # 默认同步到 hivebot
#   powershell -File tools\sync-to-profile.ps1 -Profile desktop
# 改完源码跑一次，然后重启对应宿主窗口。

param(
  [string]$Profile = 'hivebot'
)

$ErrorActionPreference = 'Stop'

$src = Split-Path -Parent $PSScriptRoot
$profileDir = Join-Path $env:DSH_HOME "profiles\$Profile"
$dst = Join-Path $profileDir 'node_modules\@local\hive-bot'

if (-not (Test-Path $profileDir)) {
  throw "找不到 profile: $profileDir"
}
if (-not (Test-Path $dst)) {
  New-Item -ItemType Directory -Path $dst -Force | Out-Null
}

# 链接态（symlink）会让 import 失败，先拆掉
$item = Get-Item $dst -Force
if ($item.LinkType) {
  Remove-Item $dst -Force
  New-Item -ItemType Directory -Path $dst -Force | Out-Null
}

$result = robocopy $src $dst /MIR /XD node_modules .git dist _pack /XF *.tgz /NFL /NDL /NJH /NJS
if ($LASTEXITCODE -ge 8) { throw "robocopy 失败，退出码 $LASTEXITCODE" }

$count = (Get-ChildItem $dst -Recurse -File).Count
Write-Host "[$Profile] 已同步 $count 个文件 -> $dst"
