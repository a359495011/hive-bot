# 升级后体检：60 秒内可达 + 数量一致；不满足就回滚到 From。
param(
  [int]$ExpectBots,
  [int]$ExpectGroups,
  [string]$From,
  [string]$To,
  [string]$Repo,
  [string]$Profile,
  [string]$HiveHome,
  [switch]$CheckOnly
)
$ErrorActionPreference = 'Continue'
$stateFile = Join-Path $HiveHome 'upgrade-state.json'
$node = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
$pnpm = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\pnpm\bin\pnpm.mjs'

function Write-State([string]$step, [string]$result, [string]$error = '') {
  @{ from = $From; to = $To; step = $step; startedAt = (Get-Date).ToString('o'); result = $result; error = $error } |
    ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $stateFile -Encoding UTF8
}

# 等宿主起来（最多 60 秒）
$deadline = (Get-Date).AddSeconds(60)
$status = $null
$port = $null
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Seconds 3
  # 不依赖进程归属：扫本机监听端口，逐个探 /hive/status
  $ports = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $_.LocalAddress -in @('127.0.0.1', '0.0.0.0', '::', '::1') } |
    Select-Object -ExpandProperty LocalPort -Unique)
  foreach ($candidate in $ports) {
    try {
      $s = Invoke-RestMethod "http://127.0.0.1:$candidate/hive/status" -TimeoutSec 2
      if ($s.brand) { $status = $s; $port = $candidate; break }
    } catch { }
  }
  if ($status) { break }
}

$ok = $status -ne $null
$bots = if ($status) { @($status.bots).Count } else { -1 }
# 群数从 bots.json 读（HTTP 列表会过滤掉私聊，口径不一致会误判）
$groups = -1
try {
  $snapshot = Get-Content -Raw (Join-Path $HiveHome 'bots.json') | ConvertFrom-Json
  $groups = @($snapshot.groups).Count
} catch { $groups = -1 }

if ($ok -and $bots -eq $ExpectBots -and $groups -eq $ExpectGroups) {
  Write-State 'done' 'ok'
  "HEALTH_OK port=$port bots=$bots groups=$groups"
  exit 0
}

if ($CheckOnly) {
  "CHECK_ONLY reachable=$($ok) port=$($port) bots=$bots/$ExpectBots groups=$groups/$ExpectGroups"
  exit 0
}

# 回滚
Write-State 'rollback' 'rolling-back' "port=$port bots=$bots/$ExpectBots groups=$groups/$ExpectGroups"
$text = Get-Content -Raw (Join-Path $Profile 'package.json')
$new = [regex]::Replace($text, 'hive-bot\.git#[0-9a-f]{7,40}', ('hive-bot.git#' + $From))
Set-Content -LiteralPath (Join-Path $Profile 'package.json') -Value $new -Encoding UTF8
& $node $pnpm -C $Profile install --config.confirmModulesPurge=false *> $null
if ($LASTEXITCODE -ne 0) {
  Write-State 'rollback' 'manual-required' "pnpm install 回滚失败（$LASTEXITCODE）"
  "ROLLBACK_FAIL manual-required"
  exit 1
}
schtasks /Delete /TN 'HiveRestartNow' /F 2>&1 | Out-Null
$tr = 'cmd /c timeout /t 10 /nobreak >nul & taskkill /IM "DeepSeek Harness.exe" /F & timeout /t 4 /nobreak >nul & start "" "D:\deepseek\DeepSeek Harness.exe"'
schtasks /Create /TN 'HiveRestartNow' /TR $tr /SC ONCE /ST 23:59 /F | Out-Null
schtasks /Run /TN 'HiveRestartNow' | Out-Null
Write-State 'rolled-back' 'rolled-back' "已回滚到 $From"
"ROLLBACK_OK to=$From"
