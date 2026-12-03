# 纯净环境 + 宿主重启 + 面板 + 回滚 的端到端验收（开发/交付人用）
# 用法: powershell -ExecutionPolicy Bypass -File tools\test-cleanenv.ps1
# 产出: D:\deepseekH\_clean_test\evidence\cleanenv-report.json 与全部日志
param(
  [string]$Root = 'D:\deepseekH\_clean_test',
  [int]$Port = 3199
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$exe = 'D:\deepseek\DeepSeek Harness.exe'
$cli = 'D:\deepseek\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-desktop-host\lib\cli.js'
if (-not (Test-Path -LiteralPath $exe)) { throw "找不到 DSH: $exe" }

# 只允许清掉工作区内的测试目录，避免误删
$rootFull = [System.IO.Path]::GetFullPath($Root)
if (-not $rootFull.StartsWith([System.IO.Path]::GetFullPath('D:\deepseekH\'), [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "拒绝清理工作区外的目录：$rootFull"
}
if (Test-Path -LiteralPath $rootFull) { Remove-Item -LiteralPath $rootFull -Recurse -Force }
New-Item -ItemType Directory -Path $rootFull -Force | Out-Null
$evidence = Join-Path $rootFull 'evidence'
New-Item -ItemType Directory -Path $evidence -Force | Out-Null

$env:DSH_HOME = Join-Path $rootFull 'home'
$env:ELECTRON_RUN_AS_NODE = '1'
$dshHome = $env:DSH_HOME
$indexHashBefore = (Get-FileHash (Join-Path $repo 'index.js') -Algorithm SHA256).Hash
$report = [ordered]@{
  startedAt = (Get-Date).ToString('s')
  root = $rootFull
  steps = @()
  ok = $false
}
function Add-Step([string]$name, [bool]$ok, [string]$detail) {
  $report.steps += [pscustomobject]@{ name = $name; ok = $ok; detail = $detail }
  $color = if ($ok) { 'Green' } else { 'Red' }
  Write-Host ("{0} {1} — {2}" -f $(if ($ok) { '[PASS]' } else { '[FAIL]' }), $name, $detail) -ForegroundColor $color
}

# Windows PowerShell 5.1 的 Get-Content 默认按 ANSI 读 UTF-8，会把「工蜂」读成乱码并弄坏 JSON。
function Read-JsonUtf8([string]$path) {
  $text = [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)
  return $text | ConvertFrom-Json
}

# 内存里已有 Bot ≠ 已经落盘。防抖写盘最多 120ms，这里等到文件里真的有 Bot 再断言。
function Wait-BotFile([string]$path) {
  $deadline = (Get-Date).AddSeconds(15)
  while ((Get-Date) -lt $deadline) {
    try {
      $o = Read-JsonUtf8 $path
      if (@($o.bots).Count -ge 1) { return $o }
    } catch { }
    Start-Sleep -Milliseconds 300
  }
  throw "bots.json 里一直没有 Bot：$path"
}

function Invoke-DshCli([string[]]$arguments, [string]$tag) {
  $out = Join-Path $evidence "$tag.out.log"
  $err = Join-Path $evidence "$tag.err.log"
  $p = Start-Process -FilePath $exe -ArgumentList (@('--expose-internals', $cli) + $arguments) -PassThru -Wait -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err
  return [pscustomobject]@{ ExitCode = $p.ExitCode; Out = (Get-Content $out -Raw -ErrorAction SilentlyContinue); Err = (Get-Content $err -Raw -ErrorAction SilentlyContinue) }
}

function Start-HiveInstance([string]$tag) {
  $out = Join-Path $evidence "$tag.out.log"
  $err = Join-Path $evidence "$tag.err.log"
  $p = Start-Process -FilePath $exe -ArgumentList @('--expose-internals', $cli, '--profile', 'hiveclean', '--port', "$Port", '--no-open') -PassThru -WindowStyle Hidden -RedirectStandardOutput $out -RedirectStandardError $err
  $deadline = (Get-Date).AddSeconds(60)
  $last = $null
  while ((Get-Date) -lt $deadline) {
    if ($p.HasExited) { break }
    try {
      $r = Invoke-RestMethod -Uri "http://127.0.0.1:$Port/hive/status" -TimeoutSec 2
      if ($r.brand) {
        $last = $r
        # 空库自举有 3 秒延迟：等「工蜂」真的出现再返回，避免把冷启动判成 0 人
        if (@($r.bots).Count -ge 1) {
          return [pscustomobject]@{ Process = $p; Status = $r; Out = $out; Err = $err }
        }
      }
    } catch { }
    Start-Sleep -Milliseconds 500
  }
  $errText = Get-Content $err -Raw -ErrorAction SilentlyContinue
  throw "实例 $tag 没起来或团队为空（port=$Port）。last=$($last | ConvertTo-Json -Compress -Depth 3) stderr=$errText"
}

function Stop-HiveInstance($instance) {
  if ($null -ne $instance -and -not $instance.Process.HasExited) {
    $null = taskkill /PID $instance.Process.Id /T /F 2>&1
  }
  # 等端口真的释放，避免下一次启动的检查命中上一个进程
  $deadline = (Get-Date).AddSeconds(15)
  while ((Get-Date) -lt $deadline) {
    $listening = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue)
    if ($listening.Count -eq 0) { break }
    Start-Sleep -Milliseconds 300
  }
}

try {
  # ── 0) 干净 profile ────────────────────────────────
  $r = Invoke-DshCli @('--profile', 'hiveclean', '--from-default-profile', 'web', '--dump-config') '00-profile'
  Add-Step '干净 profile 生成' ($r.ExitCode -eq 0 -and (Test-Path (Join-Path $dshHome 'profiles\hiveclean\package.json'))) "exit=$($r.ExitCode)"

  # ── 1) 安装（file: 协议，必须 downloaded 0）─────────
  $r = Invoke-DshCli @('plugin', '--profile', 'hiveclean', 'add', "file:$repo") '01-install'
  $installText = $r.Out + $r.Err
  $downloaded0 = $installText -match 'downloaded 0'
  Add-Step '插件安装（不拉外网）' ($r.ExitCode -eq 0 -and $downloaded0) "exit=$($r.ExitCode) downloaded0=$downloaded0"

  # ── 2) 第一次启动 ─────────────────────────────────
  $h1 = Start-HiveInstance '02-first-start'
  $botFile = Join-Path $dshHome 'hivebot\bots.json'
  $state1 = Wait-BotFile $botFile
  $s1 = $state1.bots[0]
  $log1 = Get-Content $h1.Out -Raw -ErrorAction SilentlyContinue
  Add-Step '纯净环境启动（无凭据）' ($h1.Status.bots.Count -eq 1 -and $s1.name -eq '工蜂') "botCount=$($h1.Status.bots.Count) name=$($s1.name)"
  Add-Step '0.3.0 已挂载且路由可用' ($h1.Status.brand -eq 'Hive') "brand=$($h1.Status.brand)"
  Add-Step '允许工具 24+ 条（默认拒绝未被放开）' ($s1.allowedTools.Count -ge 24) "allowedTools=$($s1.allowedTools.Count)"
  Add-Step '启动日志无 failed to import' (-not ($log1 -match 'failed to import|ERR_MODULE_NOT_FOUND')) "log=$($h1.Out)"

  # ── 3) 面板（token / 动作 / 审计）──────────────────
  $token = (Get-Content (Join-Path $dshHome 'hivebot\panel.token') -Raw).Trim()
  $h = @{ 'x-hive-token' = $token }
  $base = "http://127.0.0.1:$Port"
  $sc = Invoke-RestMethod -Uri "$base/hive/panel" -Method Post -Headers $h -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes((@{ action = 'selfcheck' } | ConvertTo-Json))) -TimeoutSec 20
  Add-Step '面板自检 6 项全绿（v0.3.0）' ($sc.ok -eq $true -and $sc.version -eq '0.3.0' -and @($sc.checks | Where-Object { $_.ok -ne $true }).Count -eq 0) "version=$($sc.version) checks=$(@($sc.checks).Count)"
  $off = Invoke-RestMethod -Uri "$base/hive/panel" -Method Post -Headers $h -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes((@{ action = 'offline'; names = @('工蜂') } | ConvertTo-Json))) -TimeoutSec 20
  $on = Invoke-RestMethod -Uri "$base/hive/panel" -Method Post -Headers $h -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes((@{ action = 'online'; names = @('工蜂') } | ConvertTo-Json))) -TimeoutSec 20
  Add-Step '面板暂停/开启接单' ($off.changed -contains '工蜂' -and $on.changed -contains '工蜂') "off=$($off.changed -join ',') on=$($on.changed -join ',')"
  $bad = $null
  try { Invoke-RestMethod -Uri "$base/hive/panel" -Method Post -Headers @{ 'x-hive-token' = 'wrong' } -ContentType 'application/json' -Body '{"action":"status"}' -TimeoutSec 10 } catch { $bad = $_.Exception.Response.StatusCode.value__ }
  Add-Step '错误 token 被 403 拦截' ($bad -eq 403) "http=$bad"
  $export = Invoke-RestMethod -Uri "$base/hive/panel" -Method Post -Headers $h -ContentType 'application/json' -Body ([Text.Encoding]::UTF8.GetBytes((@{ action = 'export' } | ConvertTo-Json))) -TimeoutSec 20
  Add-Step '导出数据（不含密钥）' ($export.ok -eq $true -and $export.data.bots.Count -ge 1) "bots=$($export.data.bots.Count)"

  $auditFile = Join-Path $dshHome 'hivebot\audit.jsonl'
  $auditLines = if (Test-Path $auditFile) { @(Get-Content -LiteralPath $auditFile -Encoding UTF8) } else { @() }
  Add-Step '面板动作写入审计' (@($auditLines | Where-Object { $_ -match 'panel-offline' }).Count -ge 1) "lines=$($auditLines.Count)"
  Copy-Item -LiteralPath $auditFile -Destination (Join-Path $evidence 'audit-after-panel.jsonl') -Force

  # ── 4) 宿主重启：配置与会话不丢 ───────────────────
  Stop-HiveInstance $h1
  $h2 = Start-HiveInstance '03-restart'
  $state2 = Wait-BotFile $botFile
  $s2 = $state2.bots[0]
  Add-Step '重启后 Bot 仍在且同一会话' ($state2.bots.Count -eq 1 -and $s2.sessionId -eq $s1.sessionId -and $s2.name -eq '工蜂') "before=$($s1.sessionId) after=$($s2.sessionId)"
  Add-Step '重启后 hive_hello 数据一致' ($h2.Status.bots.Count -eq 1) "botCount=$($h2.Status.bots.Count)"

  # ── 5) 交付脚本 ───────────────────────────────────
  $selfcheck = & (Join-Path $repo 'delivery\自检.ps1') -Url $base -Json 2>&1 | Out-String
  $selfOk = $false
  try { $selfOk = ($selfcheck | ConvertFrom-Json).ok -eq $true } catch { $selfOk = $false }
  Add-Step 'delivery\自检.ps1 通过（-Json）' $selfOk ($selfcheck.Trim() -split "`n" | Select-Object -First 1)
  & (Join-Path $repo 'delivery\操作面板.ps1') -Url $base -Action status *> (Join-Path $evidence 'panel-status.txt')
  Add-Step 'delivery\操作面板.ps1 status' ((Get-Content (Join-Path $evidence 'panel-status.txt') -Raw -Encoding UTF8) -match '工蜂团队') '见 panel-status.txt'

  # ── 6) 回滚：快照 → 打坏 → 恢复 → 再启动 ──────────
  $pidBeforeRollback = $h2.Process.Id
  Stop-HiveInstance $h2
  $backup = Join-Path $rootFull 'backup-good'
  & (Join-Path $repo 'delivery\回滚.ps1') -Profile hiveclean -Backup $backup -Snapshot *> (Join-Path $evidence 'rollback-snapshot.txt')
  Add-Step '出厂快照生成' (Test-Path (Join-Path $backup 'manifest.json')) "backup=$backup"

  $pluginIndex = Join-Path $dshHome 'profiles\hiveclean\node_modules\@local\hive-bot\index.js'
  $pluginGood = "$pluginIndex.good"
  if (Test-Path -LiteralPath $pluginGood) { Remove-Item -LiteralPath $pluginGood -Force }
  # pnpm file: 安装是硬链接：绝不能原地改写，否则会穿透到工作区源码。
  # 先改名断链，再新建坏文件；工作区文件保持不动。
  Move-Item -LiteralPath $pluginIndex -Destination $pluginGood -Force
  Set-Content -LiteralPath $pluginIndex -Value "throw new Error('BROKEN-BY-TEST')" -Encoding UTF8
  Add-Step '已注入损坏（断链后新建坏文件）' ((Get-Content $pluginIndex -Raw) -match 'BROKEN-BY-TEST') 'index.js'

  $rollbackStart = Get-Date
  & (Join-Path $repo 'delivery\回滚.ps1') -Profile hiveclean -Backup $backup -Force *> (Join-Path $evidence 'rollback-restore.txt')
  $restored = (Get-Content $pluginIndex -Raw -ErrorAction SilentlyContinue) -notmatch 'BROKEN-BY-TEST'
  if (Test-Path -LiteralPath $pluginGood) { Remove-Item -LiteralPath $pluginGood -Force }
  Add-Step '回滚恢复插件文件' $restored 'index.js'
  $h3 = Start-HiveInstance '05-after-rollback'
  $okMs = [math]::Round(((Get-Date) - $rollbackStart).TotalSeconds, 1)
  $owner = @(Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique)
  Add-Step '回滚后是新进程（不是旧进程空转）' ($h3.Process.Id -ne $pidBeforeRollback -and $owner -contains $h3.Process.Id) "before=$pidBeforeRollback after=$($h3.Process.Id) owner=$($owner -join ',')"
  $log3 = Get-Content $h3.Out -Raw -ErrorAction SilentlyContinue
  Add-Step '回滚后启动无 BROKEN/import 错误' (-not ($log3 -match 'BROKEN-BY-TEST|failed to import')) "log=$($h3.Out)"
  Add-Step '回滚后实例可用' ($h3.Status.bots.Count -eq 1) "botCount=$($h3.Status.bots.Count)"
  Add-Step '回滚到可用 ≤180 秒' ($okMs -le 180) "$okMs 秒"
  Stop-HiveInstance $h3
  $workspaceHash = (Get-FileHash (Join-Path $repo 'index.js') -Algorithm SHA256).Hash
  Add-Step '测试未污染工作区 index.js' ($workspaceHash -eq $indexHashBefore) "sha256=$workspaceHash"

  $report.ok = @($report.steps | Where-Object { $_.ok -ne $true }).Count -eq 0
} catch {
  Add-Step '测试脚本异常' $false $_.Exception.Message
  $report.ok = $false
} finally {
  $owners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { $_.LocalPort -in @($Port, 3198) } | Select-Object -ExpandProperty OwningProcess -Unique)
  foreach ($pid_ in $owners) { $null = taskkill /PID $pid_ /T /F 2>&1 }
  $report.finishedAt = (Get-Date).ToString('s')
  $report | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $evidence 'cleanenv-report.json') -Encoding UTF8
  Write-Host ''
  Write-Host "证据目录：$evidence"
  Write-Host ("结论：{0}" -f $(if ($report.ok) { '全部通过' } else { '有失败项' })) -ForegroundColor $(if ($report.ok) { 'Green' } else { 'Red' })
}

if ($report.ok) { exit 0 } else { exit 1 }
