# 安全重启：关应用 → 拉起 → 25 秒后检查是否活着 → 没活就自动回滚并再拉一次。
# 目的：让 profile 改动生效，同时保证「新配置把应用搞坏了」不会把你晾在桌面上。
# 日志：$env:DSH_HOME\hivebot\restart.log

$ErrorActionPreference = 'Continue'
$home_ = $env:DSH_HOME
if (-not $home_) { $home_ = Join-Path $env:USERPROFILE '.dsh' }
$log = Join-Path $home_ 'hivebot\restart.log'
New-Item -ItemType Directory -Path (Split-Path $log) -Force | Out-Null

function Log($message) {
  $line = "[{0}] {1}" -f (Get-Date -Format 'HH:mm:ss'), $message
  Add-Content -Path $log -Value $line -Encoding UTF8
  Write-Host $line
}

$exe = 'D:\deepseek\DeepSeek Harness.exe'
$pj = Join-Path $home_ 'profiles\desktop\package.json'
$bak = "$pj.bak-20261201-replace-dsbot"

Log '=== 安全重启开始 ==='

# 1. 关
$procs = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($procs) {
  Log ("关闭 {0} 个进程" -f $procs.Count)
  $procs | Stop-Process -Force
} else {
  Log '没有在跑的进程'
}
Start-Sleep -Seconds 4

# 2. 起
Log '启动应用'
Start-Process -FilePath $exe

# 3. 验
Start-Sleep -Seconds 25
$alive = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($alive) {
  Log ("正常：{0} 个进程在跑，Hive 已生效" -f $alive.Count)
  Log '=== 安全重启结束：成功 ==='
  exit 0
}

# 4. 倒回
Log '警告：启动后进程不存在，判定新配置有问题，开始回滚'
if (Test-Path $bak) {
  Copy-Item $bak $pj -Force
  Log '已还原 package.json（DS Bot 回到 bundle 列表）'
} else {
  Log "没有找到备份 $bak，无法回滚"
}
Start-Sleep -Seconds 2
Start-Process -FilePath $exe
Start-Sleep -Seconds 20
$alive2 = Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue
if ($alive2) {
  Log '回滚后启动成功：DS Bot 已恢复'
  Log '=== 安全重启结束：已回滚 ==='
} else {
  Log '回滚后仍未启动，需要人工检查'
  Log '=== 安全重启结束：失败 ==='
}
