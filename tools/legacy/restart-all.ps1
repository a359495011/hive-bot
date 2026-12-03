# restart-all.ps1 - hard restart: kill EVERY app instance (incl. the one hosting
# this session), then launch exactly one fresh instance that loads the synced code.
# ASCII-only: Windows PowerShell 5.1 parses BOM-less files as ANSI.
$ErrorActionPreference = 'Continue'
$log = Join-Path $PSScriptRoot 'restart-all.log'
$exe = 'D:\deepseek\DeepSeek Harness.exe'
function Log($message) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $message
  Add-Content -Path $log -Value $line -Encoding UTF8
}

Log 'watchdog v2 fired'
Start-Sleep -Seconds 15

# taskkill by image name catches instances that Get-Process -Name can miss
$out = & taskkill /F /IM "DeepSeek Harness.exe" 2>&1
Log ("taskkill: " + (($out | Out-String).Trim() -replace "`r?`n", ' | '))
Start-Sleep -Seconds 10

$left = Get-CimInstance -ClassName Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction SilentlyContinue
if ($left) {
  Log ("still alive: " + (($left | ForEach-Object { $_.ProcessId }) -join ','))
  foreach ($p in $left) { & taskkill /F /PID $p.ProcessId 2>&1 | Out-Null }
  Start-Sleep -Seconds 5
} else {
  Log 'all instances gone'
}

Start-Process -FilePath $exe
Log 'fresh instance launched'
Start-Sleep -Seconds 30

$alive = Get-CimInstance -ClassName Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction SilentlyContinue
if ($alive) {
  Log ("confirmed: {0} process(es) -> {1}" -f @($alive).Count, (($alive | ForEach-Object { $_.ProcessId }) -join ','))
} else {
  Log 'NOT running after launch, retrying once'
  Start-Process -FilePath $exe
  Start-Sleep -Seconds 30
  $alive2 = Get-CimInstance -ClassName Win32_Process -Filter "Name='DeepSeek Harness.exe'" -ErrorAction SilentlyContinue
  Log ($(if ($alive2) { "retry ok: " + @($alive2).Count + " process(es)" } else { "FAILED - needs manual action" }))
}
Log 'watchdog v2 done'
