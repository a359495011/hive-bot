# 安全重装：先停宿主 → 再装 → 再起。避免宿主运行时改 node_modules 造成并发读写。
# 用法: pwsh -NoProfile -File tools\reinstall-safe.ps1 [-KeepStopped]
param([switch]$KeepStopped)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$profileDir = Join-Path $env:USERPROFILE '.dsh\profiles\desktop'
$node = Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$pnpm = Join-Path $env:USERPROFILE '.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs'

Write-Host '[1/5] 停宿主'
Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3

Write-Host '[2/5] 删旧包'
$target = Join-Path $profileDir 'node_modules\@local\hive-bot'
if (Test-Path $target) { Remove-Item -Recurse -Force $target }

Write-Host '[3/5] 安装'
& $node $pnpm -C $profileDir install --config.confirmModulesPurge=false | Out-Null
if (-not (Test-Path (Join-Path $target 'index.js'))) { throw '安装后目录不存在：装失败' }

Write-Host '[4/5] 起宿主'
if (-not $KeepStopped) {
  Start-Process 'D:\deepseek\DeepSeek Harness.exe'
  Start-Sleep -Seconds 10
}

Write-Host '[5/5] 自检'
Push-Location $repo
try {
  # 端口每次会变：扫监听端口找 /hive/status
  $port = $null
  $deadline = (Get-Date).AddSeconds(40)
  while ((Get-Date) -lt $deadline -and $null -eq $port) {
    $ports = Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
      Where-Object { $_.LocalAddress -in @('127.0.0.1', '0.0.0.0', '::') } |
      Select-Object -ExpandProperty LocalPort -Unique
    foreach ($p in $ports) {
      try { $s = Invoke-RestMethod "http://127.0.0.1:$p/hive/status" -TimeoutSec 2; if ($s.brand) { $port = $p; break } } catch { }
    }
    if ($null -eq $port) { Start-Sleep -Seconds 2 }
  }
  if ($null -eq $port) { throw '宿主起来了但插件没挂载（/hive/status 探不到）' }
  Write-Host "端口=$port"
  node tools/verify-install.mjs --port $port
  if ($LASTEXITCODE -ne 0) { throw 'verify-install 未通过' }
} finally { Pop-Location }

Write-Host '安全重装完成'
