# restart-hive.ps1 — 计划重启：让同步进 profile 的插件代码生效。
# 由 schtasks 拉起（脱离宿主进程树，宿主被杀后本脚本仍能继续），日志写本目录。
$ErrorActionPreference = 'Continue'
$log = Join-Path $PSScriptRoot 'restart-hive.log'
function Log($message) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $message
  Add-Content -Path $log -Value $line -Encoding UTF8
}

Log '=== 计划重启开始（skipBotCheck 修复生效）==='
$procs = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($procs) {
  Log ("关闭 {0} 个进程：{1}" -f $procs.Count, ($procs.Id -join ','))
  $procs | Stop-Process -Force
} else {
  Log '没有在跑的进程'
}
Start-Sleep -Seconds 6

$exe = 'D:\deepseek\DeepSeek Harness.exe'
if (-not (Test-Path $exe)) { Log "找不到 $exe"; exit 2 }
Start-Process -FilePath $exe
Log '已拉起'

Start-Sleep -Seconds 30
$alive = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($alive) {
  Log ("正常：{0} 个进程在跑，启动时间 {1}" -f $alive.Count, ($alive | Sort-Object StartTime | Select-Object -First 1).StartTime)
  Log '=== 计划重启结束：成功 ==='
  exit 0
}
Log '警告：启动后进程不存在，需要人工处理'
Log '=== 计划重启结束：失败 ==='
exit 1
