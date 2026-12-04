# restart-hive.ps1 - restart watchdog: kill app -> wait -> relaunch -> verify.
# ASCII-only on purpose: Windows PowerShell 5.1 reads BOM-less .ps1 as ANSI,
# so any UTF-8 Chinese here would break parsing and the script would exit silently.
$ErrorActionPreference = 'Continue'
$log = Join-Path $PSScriptRoot 'restart-hive.log'
$exe = 'D:\deepseek\DeepSeek Harness.exe'
function Log($message) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $message
  Add-Content -Path $log -Value $line -Encoding UTF8
}

Log 'watchdog fired'
Start-Sleep -Seconds 12

$procs = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($procs) {
  Log ("closing {0} process(es): {1}" -f $procs.Count, ($procs.Id -join ','))
  $procs | Stop-Process -Force
  Log 'kill done'
} else {
  Log 'no running process'
}
Start-Sleep -Seconds 8

Start-Process -FilePath $exe
Log 'relaunch attempt 1 issued'
Start-Sleep -Seconds 25

$alive = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if (-not $alive) {
  Log 'not up, retry'
  Start-Process -FilePath $exe
  Log 'relaunch attempt 2 issued'
  Start-Sleep -Seconds 25
  $alive = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
}
if ($alive) {
  Log ("confirmed running: {0} process(es), earliest start {1}" -f $alive.Count, ($alive | Sort-Object StartTime | Select-Object -First 1).StartTime)
} else {
  Log 'FAILED twice, needs manual action'
}
Log 'watchdog done'
