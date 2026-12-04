# 升级：切 pin → 装 → 自检 → 交给体检脚本重启
# 用法: pwsh -NoProfile -File tools\upgrade.ps1 -To <commit> [-DryRun]
param(
  [Parameter(Mandatory = $true)][string]$To,
  [string]$Repo = 'D:\deepseekH\hive-bot',
  [string]$Profile = 'C:\Users\Administrator\.dsh\profiles\desktop',
  [string]$HiveHome = 'C:\Users\Administrator\.dsh\hivebot',
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$stateFile = Join-Path $HiveHome 'upgrade-state.json'
$profilePkg = Join-Path $Profile 'package.json'
$node = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$pnpm = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs'

function Set-Step([string]$step, [string]$result = '') {
  # 有序字典不能用 Add-Member 改值，必须按 key 赋值
  $state['step'] = $step
  if ($result -ne '') { $state['result'] = $result }
  $state | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $stateFile -Encoding UTF8
}

# 1) 预检
$text = Get-Content -Raw $profilePkg
$m = [regex]::Match($text, 'hive-bot\.git#([0-9a-f]{7,40})')
if (-not $m.Success) { throw 'profile 里找不到 hive-bot 的 git pin' }
$from = $m.Groups[1].Value
if ($from -eq $To) { "SKIP 已经是 $To"; exit 0 }
$free = (Get-PSDrive -Name D -ErrorAction SilentlyContinue).Free
if ($free -and $free -lt 200MB) { throw "磁盘不足 200MB（剩余 $free）" }

$state = [ordered]@{ from = $from; to = $To; step = 'preflight'; startedAt = (Get-Date).ToString('o'); result = ''; error = '' }
Set-Step 'preflight'

# 0) 先探网：不通就退出，绝不动 pin
Push-Location $Repo
try { $probe = & git ls-remote --heads origin 2>&1 | Out-String } finally { Pop-Location }
if ($LASTEXITCODE -ne 0) {
  Set-Step 'preflight' 'net-down'
  "NET_DOWN 未做任何更改：$($probe.Trim())"
  exit 2
}

# 2) 备份
$backup = Join-Path $HiveHome ("bots.json.bak-upgrade-" + (Get-Date -Format 'yyyyMMdd-HHmmss'))
Copy-Item (Join-Path $HiveHome 'bots.json') $backup
$botsBefore = (Get-Content -Raw $backup | ConvertFrom-Json).bots.Count
$groupsBefore = (Get-Content -Raw $backup | ConvertFrom-Json).groups.Count
Set-Step 'backup'
"BACKUP $backup bots=$botsBefore groups=$groupsBefore"

if ($DryRun) { "DRY_RUN ok from=$from to=$To"; exit 0 }

# 3) 切 pin
$new = [regex]::Replace($text, 'hive-bot\.git#[0-9a-f]{7,40}', ('hive-bot.git#' + $To))
Set-Content -LiteralPath $profilePkg -Value $new -Encoding UTF8
Set-Step 'pin'

# 4) 安装（失败就回退 pin 并重装，绝不停在“pin 已换、包没装”的状态）
& $node $pnpm -C $Profile install --config.confirmModulesPurge=false *> (Join-Path $Repo 'tools\_upgrade-install.log')
if ($LASTEXITCODE -ne 0) {
  $code = $LASTEXITCODE
  $tail = (Get-Content (Join-Path $Repo 'tools\_upgrade-install.log') -ErrorAction SilentlyContinue | Select-Object -Last 5) -join ' | '
  $text2 = Get-Content -Raw $profilePkg
  $back = [regex]::Replace($text2, 'hive-bot\.git#[0-9a-f]{7,40}', ('hive-bot.git#' + $from))
  Set-Content -LiteralPath $profilePkg -Value $back -Encoding UTF8
  & $node $pnpm -C $Profile install --config.confirmModulesPurge=false *> $null
  Set-Step 'install' 'rolled-back'
  throw "pnpm install 失败（$code），已回退到 $from。输出尾部：$tail"
}
Set-Step 'install'

# 5) 自检（端口无关，verify-install 允许不带端口时跳过 HTTP 两项）
$verify = & $node (Join-Path $Repo 'tools\verify-install.mjs') 2>&1 | Out-String
if ($LASTEXITCODE -ne 0) { throw "verify-install 失败：$verify" }
Set-Step 'verify'

# 6) 交给体检脚本（脱离本进程重启并检查；失败自动回滚）
Set-Step 'restarting'
# 计划任务的命令行有 261 字符上限：写一个短脚本，让它自己去带参数调体检
$runner = Join-Path $Repo 'tools\_upgrade-run.ps1'
$runnerBody = @"
`$ErrorActionPreference = 'Continue'
`$log = '$Repo\tools\_upgrade-run.log'
"`$(Get-Date -Format o) runner start" | Add-Content -LiteralPath `$log -Encoding UTF8
Start-Sleep -Seconds 15
taskkill /IM "DeepSeek Harness.exe" /F 2>&1 | Out-Null
Start-Sleep -Seconds 4
Start-Process 'D:\deepseek\DeepSeek Harness.exe'
Start-Sleep -Seconds 2
powershell.exe -NoProfile -ExecutionPolicy Bypass -File '$Repo\tools\upgrade-health.ps1' -ExpectBots $botsBefore -ExpectGroups $groupsBefore -From '$from' -To '$To' -Repo '$Repo' -Profile '$Profile' -HiveHome '$HiveHome' *>> `$log
"`$(Get-Date -Format o) health exit=`$LASTEXITCODE" | Add-Content -LiteralPath `$log -Encoding UTF8
"@
Set-Content -LiteralPath $runner -Value $runnerBody -Encoding UTF8
schtasks /Delete /TN 'HiveUpgrade' /F 2>&1 | Out-Null
schtasks /Create /TN 'HiveUpgrade' /TR "powershell.exe -NoProfile -ExecutionPolicy Bypass -File $runner" /SC ONCE /ST 23:59 /F | Out-Null
schtasks /Run /TN 'HiveUpgrade' | Out-Null
"UPGRADE_SCHEDULED from=$from to=$To runner=$runner"
