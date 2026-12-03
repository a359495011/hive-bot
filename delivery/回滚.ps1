# 工蜂备份 / 回滚（给装机人 / 售后）
#
# 出厂时先做一次快照（没有插件也算快照，回滚就是回到没有插件的干净态）：
#   powershell -ExecutionPolicy Bypass -File delivery\回滚.ps1 -Profile desktop -Backup D:\backup\desktop-factory -Snapshot
#
# 装坏了回滚：
#   powershell -ExecutionPolicy Bypass -File delivery\回滚.ps1 -Profile desktop -Backup D:\backup\desktop-factory
#
# 默认只动程序，不动 %USERPROFILE%\.dsh\hivebot\ 里的团队与知识；
# 要连数据一起恢复，加 -WithData（慎用：会覆盖这段时间新建的 Bot）。
param(
  [Parameter(Mandatory = $true)][string]$Profile,
  [Parameter(Mandatory = $true)][string]$Backup,
  [switch]$Snapshot,
  [switch]$WithData,
  [switch]$Force
)
$ErrorActionPreference = 'Stop'

$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$profileDir = Join-Path $dshHome "profiles\$Profile"
$backupDir = [System.IO.Path]::GetFullPath($Backup)
$manifestPath = Join-Path $backupDir 'manifest.json'

if (-not (Test-Path -LiteralPath $profileDir)) {
  throw "找不到 profile：$profileDir。先确认 DSH 装过并启动过一次。"
}

function Copy-IfExists([string]$from, [string]$toDir) {
  if (Test-Path -LiteralPath $from) {
    Copy-Item -LiteralPath $from -Destination $toDir -Force
    return $true
  }
  return $false
}

if ($Snapshot) {
  New-Item -ItemType Directory -Path $backupDir -Force | Out-Null
  $copied = @()
  foreach ($name in @('package.json', 'pnpm-lock.yaml', 'cordis.patch.yml', 'cordis.yml')) {
    if (Copy-IfExists (Join-Path $profileDir $name) $backupDir) { $copied += $name }
  }

  $pluginSrc = Join-Path $profileDir 'node_modules\@local\hive-bot'
  $hadPlugin = Test-Path -LiteralPath $pluginSrc
  $pluginDst = Join-Path $backupDir 'plugin'
  if (Test-Path -LiteralPath $pluginDst) { Remove-Item -LiteralPath $pluginDst -Recurse -Force }
  if ($hadPlugin) {
    $null = robocopy $pluginSrc $pluginDst /MIR /NFL /NDL /NJH /NJS
    if ($LASTEXITCODE -ge 8) { throw "复制插件失败（robocopy exit=$LASTEXITCODE）" }
  }

  $hiveHome = Join-Path $dshHome 'hivebot'
  if ($WithData) {
    $dataDst = Join-Path $backupDir 'data'
    New-Item -ItemType Directory -Path $dataDst -Force | Out-Null
    foreach ($name in @('bots.json', 'knowledge.json')) {
      $null = Copy-IfExists (Join-Path $hiveHome $name) $dataDst
    }
  }

  $manifest = [ordered]@{
    schema = 'hive-backup/v1'
    createdAt = (Get-Date).ToString('s')
    profile = $Profile
    dshHome = $dshHome
    hadPlugin = $hadPlugin
    withData = [bool]$WithData
    files = $copied
  }
  $manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $manifestPath -Encoding UTF8

  Write-Host "✅ 快照完成：$backupDir" -ForegroundColor Green
  Write-Host "   profile=$Profile  hadPlugin=$hadPlugin  withData=$([bool]$WithData)"
  Write-Host "   回滚命令：powershell -ExecutionPolicy Bypass -File delivery\回滚.ps1 -Profile $Profile -Backup `"$backupDir`""
  exit 0
}

# ── 回滚 ──────────────────────────────────────────────
if (-not (Test-Path -LiteralPath $manifestPath)) {
  throw "这个目录不是工蜂快照（缺 manifest.json）：$backupDir。请用 -Snapshot 先做快照。"
}
$manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json

$running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like '*DeepSeek*' })
if ($running.Count -gt 0 -and -not $Force) {
  throw "DSH 还在运行（$($running.Count) 个进程）。先从托盘完全退出，再跑回滚；确认已退出可加 -Force。"
}

$start = Get-Date
$dshVersion = 'unknown'
try { $dshVersion = (& dsh --version 2>$null | Select-Object -First 1) } catch { }

$pluginDst = Join-Path $profileDir 'node_modules\@local\hive-bot'
if (Test-Path -LiteralPath $pluginDst) { Remove-Item -LiteralPath $pluginDst -Recurse -Force }
if ($manifest.hadPlugin -eq $true) {
  $pluginSrc = Join-Path $backupDir 'plugin'
  if (-not (Test-Path -LiteralPath $pluginSrc)) { throw "快照里声明有插件，但 plugin 目录不存在：$pluginSrc" }
  $null = robocopy $pluginSrc $pluginDst /MIR /NFL /NDL /NJH /NJS
  if ($LASTEXITCODE -ge 8) { throw "恢复插件失败（robocopy exit=$LASTEXITCODE）" }
}

foreach ($name in @('package.json', 'pnpm-lock.yaml', 'cordis.patch.yml', 'cordis.yml')) {
  $src = Join-Path $backupDir $name
  if (Test-Path -LiteralPath $src) { Copy-Item -LiteralPath $src -Destination $profileDir -Force }
}

# 兜底：如果恢复回来的 package.json 仍登记插件，确保 bundles 里也有它（只补不删）。
$pkgPath = Join-Path $profileDir 'package.json'
try {
  $pkg = Get-Content -LiteralPath $pkgPath -Raw | ConvertFrom-Json
  $declared = $null -ne $pkg.dependencies.'@local/hive-bot'
  $bundled = @($pkg.dsh.profile.bundles) -contains '@local/hive-bot'
  if ($declared -and -not $bundled -and $manifest.hadPlugin -eq $true) {
    $pkg.dsh.profile.bundles = @($pkg.dsh.profile.bundles) + '@local/hive-bot'
    $pkg | ConvertTo-Json -Depth 10 | Set-Content -LiteralPath $pkgPath -Encoding UTF8
    Write-Host '⚠ 已把 @local/hive-bot 补回 bundles（快照里缺失）'
  }
} catch {
  Write-Host "⚠ package.json 解析失败：$($_.Exception.Message)" -ForegroundColor Yellow
}

if ($WithData -and $manifest.withData -eq $true) {
  $dataSrc = Join-Path $backupDir 'data'
  $hiveHome = Join-Path $dshHome 'hivebot'
  New-Item -ItemType Directory -Path $hiveHome -Force | Out-Null
  foreach ($name in @('bots.json', 'knowledge.json')) {
    $src = Join-Path $dataSrc $name
    if (Test-Path -LiteralPath $src) {
      Copy-Item -LiteralPath $src -Destination (Join-Path $hiveHome ($name + '.pre-restore-' + (Get-Date -Format 'yyyyMMddHHmmss'))) -Force
      Copy-Item -LiteralPath $src -Destination (Join-Path $hiveHome $name) -Force
    }
  }
}

$elapsed = [math]::Round(((Get-Date) - $start).TotalSeconds, 1)
Write-Host ''
Write-Host "✅ 回滚完成，用时 $elapsed 秒（DSH $dshVersion）" -ForegroundColor Green
Write-Host "   恢复来源：$backupDir"
Write-Host "   插件状态：$(if ($manifest.hadPlugin -eq $true) { '已恢复到快照版本' } else { '已移除（快照时没有插件）' })"
Write-Host "   数据目录：$(if ($WithData) { '已从快照恢复（旧文件留了 .pre-restore-*）' } else { '未动' })"
Write-Host '   下一步：打开 DSH → 对话里发「调用 hive_hello」→ 核对 botCount。'
Write-Host '   3 分钟判据：从执行本脚本到 hive_hello 返回 ok:true，总时长 ≤ 180 秒。'
