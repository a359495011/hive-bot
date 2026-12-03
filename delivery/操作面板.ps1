# 工蜂标准化操作面板（命令行）
#
# 直接双击/运行进入菜单：
#   powershell -ExecutionPolicy Bypass -File delivery\操作面板.ps1
#
# 也可以非交互执行（给自动化/验收用）：
#   ... -Action status
#   ... -Action offline -Names 客服
#   ... -Action online  -All
#   ... -Action export  [-OutDir D:\导出]
#   ... -Action selfcheck
#   ... -Action report
param(
  [string]$Url = '',
  [ValidateSet('', 'status', 'online', 'offline', 'export', 'selfcheck', 'report', 'probe')][string]$Action = '',
  [string[]]$Names = @(),
  [switch]$All,
  [string]$OutDir = ''
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_hive.ps1')

$script:BaseUrl = Find-HiveEndpoint -Url $Url

function Show-Team {
  $r = Invoke-HivePanel -BaseUrl $script:BaseUrl -Body @{ action = 'status' } -TimeoutSec 15
  Write-Host ''
  Write-Host ("===== 工蜂团队（{0} 人 / {1} 群 / {2} 条知识）=====" -f $r.botCount, $r.groupCount, $r.knowledgeCount) -ForegroundColor Cyan
  $r.queue | ForEach-Object {
    Write-Host ("  {0,-10} 状态={1,-8} 上线={2} 待投={3} 已发={4}" -f $_.bot, $_.status, $_.online, $_.pending, $_.inflight)
  }
  if (@($r.queue).Count -eq 0) { Write-Host '  （还没有队列记录）' }
  Write-Host ''
}

function Set-TeamOnline([bool]$Online) {
  $action = if ($Online) { 'online' } else { 'offline' }
  $names = @($Names)
  if ($names.Count -eq 0 -and -not $All) {
    Show-Team
    $answer = (Read-Host ("要{0}谁？输入名字，逗号分隔；直接回车=全部" -f $(if ($Online) { '开启接单：' } else { '暂停业务：' }))).Trim()
    if ($answer -eq '') { $All = $true } else { $names = @($answer -split '[,，\s]+' | Where-Object { $_ -ne '' }) }
  }
  $body = @{ action = $action }
  if ($All) { $body.all = $true } else { $body.names = $names }
  $r = Invoke-HivePanel -BaseUrl $script:BaseUrl -Body $body -TimeoutSec 20
  if ($r.ok -ne $true) { throw $r.message }
  Write-Host ("✅ 已{0}：{1}" -f $(if ($Online) { '开启接单' } else { '暂停业务' }), ($r.changed -join '、')) -ForegroundColor Green
  if (@($r.missing).Count -gt 0) { Write-Host ("⚠ 没找到：{0}" -f ($r.missing -join '、')) -ForegroundColor Yellow }
}

function Export-Data {
  $r = Invoke-HivePanel -BaseUrl $script:BaseUrl -Body @{ action = 'export' } -TimeoutSec 60
  if ($r.ok -ne $true) { throw $r.message }
  if ($OutDir -eq '') { $OutDir = Join-Path ([Environment]::GetFolderPath('MyDocuments')) 'Hive导出' }
  New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
  $file = Join-Path $OutDir ("Hive导出-{0}.json" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
  $r.data | ConvertTo-Json -Depth 30 | Set-Content -LiteralPath $file -Encoding UTF8
  Write-Host "✅ 已导出：$file" -ForegroundColor Green
  Write-Host ("   {0} 人 / {1} 个群 / {2} 条工作流 / {3} 条已验证规则；不含密钥与聊天原文。" -f $r.data.bots.Count, $r.data.groups.Count, $r.data.workflows.Count, $r.data.knowledge.Count)
}

function Show-Report {
  $r = Invoke-HivePanel -BaseUrl $script:BaseUrl -Body @{ action = 'report' } -TimeoutSec 20
  if ($r.ok -ne $true) {
    Write-Host "没有报告：$($r.message)" -ForegroundColor Yellow
    return
  }
  Write-Host ''
  Write-Host $r.markdown
  Write-Host ''
  Write-Host "报告文件：$($r.path)" -ForegroundColor DarkGray
}

function Invoke-NamedAction([string]$name) {
  switch ($name) {
    'status' { Show-Team }
    'online' { Set-TeamOnline $true }
    'offline' { Set-TeamOnline $false }
    'export' { Export-Data }
    'report' { Show-Report }
    'probe' {
      $r = Invoke-HivePanel -BaseUrl $script:BaseUrl -Body @{ action = 'probe' } -TimeoutSec 60
      Write-Host ("模型自检：{0}　回复：{1}　耗时：{2}ms" -f $(if ($r.modelOk) { '通过' } else { '未通过' }), $r.reply, $r.ms) -ForegroundColor $(if ($r.modelOk) { 'Green' } else { 'Red' })
    }
    'selfcheck' {
      & (Join-Path $PSScriptRoot '自检.ps1') -Url $script:BaseUrl
    }
    default { throw "不认识的动作：$name" }
  }
}

if ($Action -ne '') {
  Invoke-NamedAction $Action
  exit 0
}

while ($true) {
  Write-Host ''
  Write-Host '========== 工蜂操作面板 ==========' -ForegroundColor Cyan
  Write-Host '  1  开启接单（让指定的人恢复消费消息）'
  Write-Host '  2  暂停业务（下线指定的人，消息留在队列）'
  Write-Host '  3  导出数据（团队 + 工作流 + 已验证规则）'
  Write-Host '  4  运行自检'
  Write-Host '  5  看最新复盘报告'
  Write-Host '  6  看团队状态'
  Write-Host '  7  模型连通性自检（会真发一条消息）'
  Write-Host '  0  退出'
  Write-Host ''
  $choice = (Read-Host '请输入编号').Trim()
  try {
    switch ($choice) {
      '1' { Set-TeamOnline $true }
      '2' { Set-TeamOnline $false }
      '3' { Export-Data }
      '4' { Invoke-NamedAction 'selfcheck' }
      '5' { Show-Report }
      '6' { Show-Team }
      '7' { Invoke-NamedAction 'probe' }
      '0' { Write-Host '已退出。'; exit 0 }
      default { Write-Host '没有这个编号，重输。' -ForegroundColor Yellow }
    }
  } catch {
    Write-Host "❌ $($_.Exception.Message)" -ForegroundColor Red
  }
}
