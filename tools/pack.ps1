# pack.ps1 —— 打 Skill 安装包并更新发布清单（只记哈希，不记包体）
#
# 做三件事：
#   1) 用当前代码生成 dist/hive-bot-skill-<ver>/（白名单 + 纯净性自检）
#   2) 压缩成 dist/hive-bot-skill-<ver>.zip
#   3) 把 bytes / sha256 / 源 commit 写进 docs/发布清单.md（入库，只记哈希）
#
# 用法: pwsh -NoProfile -File tools/pack.ps1
param(
  [string]$Note = ''
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$node = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
if (-not (Test-Path -LiteralPath $node)) { $node = 'node' }

Push-Location $repo
try {
  "===== 1) 生成暂存目录 ====="
  & $node 'tools/build-skill-package.mjs'
  if ($LASTEXITCODE -ne 0) { throw "构建失败（exit=$LASTEXITCODE）" }

  $ver = (Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
  $stage = Join-Path $repo "dist\hive-bot-skill-$ver"
  $zip = Join-Path $repo "dist\hive-bot-skill-$ver.zip"

  "===== 2) 压缩 ====="
  Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
  Compress-Archive -Path (Join-Path $stage '*') -DestinationPath $zip -Force
  $bytes = (Get-Item -LiteralPath $zip).Length
  $sha = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLower()
  "zip: $zip"
  "bytes=$bytes"
  "sha256=$sha"

  "===== 3) 更新发布清单 ====="
  $headFile = Join-Path $repo '.git\HEAD'
  $head = (Get-Content -LiteralPath $headFile -Raw).Trim()
  $commit = if ($head -like 'ref: *') {
    $ref = Join-Path $repo ('.git\' + $head.Substring(5).Trim())
    if (Test-Path -LiteralPath $ref) { (Get-Content -LiteralPath $ref -Raw).Trim() } else { 'unknown' }
  } else { $head }

  $fileCount = (Get-ChildItem -LiteralPath $stage -Recurse -File | Measure-Object).Count
  $markers = @()
  if ((Select-String -LiteralPath (Join-Path $stage 'index.js') -Pattern 'hive_knowledge_distill' -SimpleMatch -ErrorAction SilentlyContinue)) { $markers += '蒸馏' }
  if (Test-Path (Join-Path $stage 'src\host\coordinator.js')) { $markers += '空壳自举' }
  if ((Select-String -LiteralPath (Join-Path $stage 'index.js') -Pattern 'hive_audit' -SimpleMatch -ErrorAction SilentlyContinue)) { $markers += '审计' }
  if ((Select-String -LiteralPath (Join-Path $stage 'index.js') -Pattern 'hive_run_report' -SimpleMatch -ErrorAction SilentlyContinue)) { $markers += '复盘报告' }
  if (Test-Path (Join-Path $stage 'delivery\自检.ps1')) { $markers += '出厂三件套' }
  $markerText = ($markers -join '+')

  $manifest = Join-Path $repo 'docs\发布清单.md'
  if (-not (Test-Path -LiteralPath $manifest)) {
    @"
# 发布清单

> 只记哈希，不记包体。包在 ``dist/``（已 gitignore），换机/交付时需单独带走。

| 时间 | 版本 | bytes | sha256 | 源 commit | 内容 | 备注 |
|---|---|---|---|---|---|---|
"@ | Set-Content -LiteralPath $manifest -Encoding utf8
  }
  $row = "| {0} | {1} | {2} | ``{3}`` | ``{4}`` | {5} | {6} |" -f (Get-Date -Format 'yyyy-MM-dd HH:mm'), $ver, $bytes, $sha, $commit.Substring(0,[Math]::Min(7,$commit.Length)), $markerText, $Note
  Add-Content -LiteralPath $manifest -Value $row -Encoding utf8
  "已写入 $manifest"
  Get-Content -LiteralPath $manifest -Tail 3
} finally {
  Pop-Location
}
