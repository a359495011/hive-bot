# phase2-run.ps1 — 在隔离 0.3.0 headless 实例里跑一条任务并留存事件
# 用法: powershell -File tools\phase2-run.ps1 -Root <临时home> -Tag <名字> -Prompt "..." [-Json]
param(
  [Parameter(Mandatory = $true)][string]$Root,
  [Parameter(Mandatory = $true)][string]$Tag,
  [string]$Prompt = '',
  [string]$PromptFile = '',
  [switch]$Json,
  [int]$TimeoutSec = 240
)
$ErrorActionPreference = 'Stop'
$exe = 'D:\deepseek\DeepSeek Harness.exe'
$cli = 'D:\deepseek\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js'
if (-not (Test-Path -LiteralPath $exe)) { throw "找不到 DSH: $exe" }
if ($PromptFile -ne '') { $Prompt = [System.IO.File]::ReadAllText($PromptFile, [System.Text.Encoding]::UTF8) }
if ($Prompt.Trim() -eq '') { throw 'Prompt 不能为空' }

$psi = [System.Diagnostics.ProcessStartInfo]::new($exe)
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.StandardOutputEncoding = [System.Text.Encoding]::UTF8
$psi.StandardErrorEncoding = [System.Text.Encoding]::UTF8
# Windows PowerShell 5.1（.NET Framework）没有 ProcessStartInfo.ArgumentList，只能用 Arguments 字符串
$argParts = @('--expose-internals', ('"' + $cli + '"'), '--profile', 'phase2')
if ($Json) { $argParts += '--json' }
$argParts += ('"' + ($Prompt -replace '"', '\"') + '"')
$psi.Arguments = ($argParts -join ' ')
$psi.Environment['DSH_HOME'] = $Root
$psi.Environment['ELECTRON_RUN_AS_NODE'] = '1'

$cred = Join-Path $Root '.credentials.yaml'
if (Test-Path -LiteralPath $cred) {
  $raw = [System.IO.File]::ReadAllText($cred, [System.Text.Encoding]::UTF8)
  if ($raw -match '(?m)^DEEPSEEK_API_KEY:\s*(\S+)\s*$') { $psi.Environment['DEEPSEEK_API_KEY'] = $matches[1] }
}

$p = [System.Diagnostics.Process]::Start($psi)
$outTask = $p.StandardOutput.ReadToEndAsync()
$errTask = $p.StandardError.ReadToEndAsync()
$exited = $p.WaitForExit($TimeoutSec * 1000)
if (-not $exited) {
  try { $p.Kill($true) } catch { }
  throw "任务超时（${TimeoutSec}s）：$Tag"
}
$p.WaitForExit()
$outFile = Join-Path $Root ("$Tag.out.jsonl")
$errFile = Join-Path $Root ("$Tag.err.log")
[System.IO.File]::WriteAllText($outFile, $outTask.Result, [System.Text.UTF8Encoding]::new($false))
[System.IO.File]::WriteAllText($errFile, $errTask.Result, [System.Text.UTF8Encoding]::new($false))
Write-Host "TAG=$Tag EXIT=$($p.ExitCode) OUT=$outFile ERR=$errFile"
Get-Content $outFile -Tail 3
exit $p.ExitCode
