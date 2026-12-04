# archive-memory.ps1 —— 记忆闭环一键归档（确定性，不依赖模型判断）
#
# 做三件事：
#   1) 当天主会话 .zstd → docs/sessions/<日期>-session.log（多帧 zstd 逐帧解）
#   2) $DSH_HOME/hivebot/bots.json → docs/backups/bots-<日期>.json
#   3) 可选 -Commit：git add + commit（**永不 push**）
#
# 用法：
#   pwsh -File tools/archive-memory.ps1                 # 只落盘，不提交
#   pwsh -File tools/archive-memory.ps1 -Commit         # 落盘并提交（不 push）
#   pwsh -File tools/archive-memory.ps1 -Date 2026-12-02
#
# 注意：本机沙箱禁止捕获原生命令输出（会走命名管道），因此这里只用退出码判定，
#       node/git 的屏显输出会直接打印到控制台，不写进变量。

param(
  [string]$Date = (Get-Date -Format 'yyyy-MM-dd'),
  [switch]$Commit,
  [switch]$DryRun
)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$dshHome = if ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$sessionsRoot = Join-Path $dshHome 'sessions\--D-deepseekH--'
$logOut = Join-Path $repo "docs\sessions\$Date-session.log"
$botSrc = Join-Path $dshHome 'hivebot\bots.json'
$botOut = Join-Path $repo "docs\backups\bots-$Date.json"
$unpacker = Join-Path $PSScriptRoot 'unpack-session.cjs'

$node = 'C:\Users\Administrator\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe'
if (-not (Test-Path -LiteralPath $node)) { $node = 'node' }

function Get-Sha256($path) { (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLower() }

# 不调用 git 取 HEAD，直接读 .git 下的 ref，避开输出捕获
function Get-HeadSha($repoRoot) {
  $headFile = Join-Path $repoRoot '.git\HEAD'
  if (-not (Test-Path -LiteralPath $headFile)) { return 'unknown' }
  $head = (Get-Content -LiteralPath $headFile -Raw).Trim()
  if ($head -like 'ref: *') {
    $refPath = Join-Path $repoRoot ('.git\' + $head.Substring(5).Trim())
    if (Test-Path -LiteralPath $refPath) { return (Get-Content -LiteralPath $refPath -Raw).Trim() }
    $packed = Join-Path $repoRoot '.git\packed-refs'
    if (Test-Path -LiteralPath $packed) {
      $refName = $head.Substring(5).Trim()
      foreach ($line in Get-Content -LiteralPath $packed) {
        if ($line -notmatch '^#' -and $line.EndsWith($refName)) { return ($line.Split(' ')[0]) }
      }
    }
    return 'unknown-ref'
  }
  return $head
}

$report = [ordered]@{
  date = $Date
  sessionLog = 'SKIPPED'
  botsBackup = 'SKIPPED'
  committed = 'no'
}

"=== 记忆归档 $Date ==="
"repo: $repo"
"DSH_HOME: $dshHome"

# ── 1) 会话日志（按日期窗口选会话；源文件比日志新则重解）──
if (-not (Test-Path -LiteralPath $sessionsRoot)) {
  $report.sessionLog = "MISSING: 会话目录不存在 $sessionsRoot"
} else {
  $candidates = Get-ChildItem -LiteralPath $sessionsRoot -Recurse -File -Filter 'session.v4.jsonl.zstd' |
    Where-Object { $_.LastWriteTime.ToString('yyyy-MM-dd') -eq $Date }
  $candidateCount = @($candidates).Count
  if ($candidateCount -eq 0) {
    $report.sessionLog = "MISSING: $Date 当天没有会话文件（目录 $sessionsRoot）"
  } else {
    # 同日多个会话时取「最近活跃」的那个（当天的真实工作会话一定是最后还在写的）；
    # 不用体积：巡检/告警类会话可能更大，会把主会话挤掉。
    $source = $candidates | Sort-Object @{Expression='LastWriteTime';Descending=$true}, @{Expression='Length';Descending=$true} | Select-Object -First 1
    $logStale = $true
    if ((Test-Path -LiteralPath $logOut) -and (Get-Item -LiteralPath $logOut).Length -gt 0) {
      $logStale = (Get-Item -LiteralPath $logOut).LastWriteTime -lt $source.LastWriteTime
    }
    if (-not $logStale) {
      $report.sessionLog = "已存在且不旧于源文件（$((Get-Item -LiteralPath $logOut).Length) bytes，候选 $candidateCount 个），跳过"
    } elseif ($DryRun) {
      $report.sessionLog = "DRY-RUN 将解包 $($source.FullName)（候选 $candidateCount 个）"
    } else {
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $logOut) | Out-Null
      & $node $unpacker $source.FullName $logOut
      if ($LASTEXITCODE -ne 0) { throw "解包失败（exit=$LASTEXITCODE）：$($source.FullName)" }
      $report.sessionLog = "解包成功（$((Get-Item -LiteralPath $logOut).Length) bytes，源 $($source.Name.Substring(0,20))… $($source.LastWriteTime.ToString('MM-dd HH:mm'))，候选 $candidateCount 个）"
    }
  }
}

# ── 2) bots.json 快照 ──
if (-not (Test-Path -LiteralPath $botSrc)) {
  $report.botsBackup = "MISSING: $botSrc"
} elseif ((Test-Path -LiteralPath $botOut) -and (Get-Sha256 $botOut) -eq (Get-Sha256 $botSrc)) {
  $report.botsBackup = '内容未变，跳过'
} elseif ($DryRun) {
  $report.botsBackup = "DRY-RUN 将复制 $((Get-Item -LiteralPath $botSrc).Length) bytes"
} else {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $botOut) | Out-Null
  Copy-Item -LiteralPath $botSrc -Destination $botOut -Force
  $json = Get-Content -LiteralPath $botOut -Raw | ConvertFrom-Json
  $report.botsBackup = "已快照（$((Get-Item -LiteralPath $botOut).Length) bytes，botCount=$($json.bots.Count)）"
}

# ── 3) 提交（永不 push）──
if ($Commit -and -not $DryRun) {
  Push-Location $repo
  try {
    git add docs/sessions docs/backups
    if ($LASTEXITCODE -ne 0) { throw "git add 失败（exit=$LASTEXITCODE）" }
    git diff --cached --quiet
    $hasStaged = ($LASTEXITCODE -ne 0)   # 1 = 有暂存改动，0 = 无
    if (-not $hasStaged) {
      $report.committed = '无变更，未提交'
    } else {
      git commit -m "chore(memory): $Date 记忆归档（会话原文 + bots 快照）"
      if ($LASTEXITCODE -ne 0) { throw "git commit 失败（exit=$LASTEXITCODE）" }
      $report.committed = (Get-HeadSha $repo)
    }
  } finally { Pop-Location }
}

""
$report.GetEnumerator() | ForEach-Object { "{0,-12} {1}" -f $_.Key, $_.Value }
""
"提醒：本脚本不会 push；提交后请人工确认再推。"
