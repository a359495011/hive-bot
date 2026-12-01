# 重启 DSH 桌面应用，让 profile 改动生效（Hive 取代 DS Bot）。
# 会先等 3 秒再动手，避免你在打字时被关窗。

$ErrorActionPreference = 'Stop'
$exe = 'D:\deepseek\DeepSeek Harness.exe'
if (-not (Test-Path $exe)) { throw "找不到应用：$exe" }

Write-Host '3 秒后重启 DeepSeek Harness…'
Start-Sleep -Seconds 3

$procs = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($procs) {
  Write-Host ("关闭 {0} 个进程…" -f $procs.Count)
  $procs | Stop-Process -Force
  Start-Sleep -Seconds 3
}

Write-Host '重新启动…'
Start-Process -FilePath $exe
Write-Host '已启动。窗口出现后，Hive 就在里面了（工具：hive_bot_create / hive_group_post …）。'
