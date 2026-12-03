# 工蜂一键自检（客户/装机人都能跑）
# 用法:
#   powershell -ExecutionPolicy Bypass -File delivery\自检.ps1
#   powershell -ExecutionPolicy Bypass -File delivery\自检.ps1 -ProbeModel   # 真发一条消息验证模型
#   powershell -ExecutionPolicy Bypass -File delivery\自检.ps1 -Json          # 输出机器可读 JSON
param(
  [string]$Url = '',
  [switch]$ProbeModel,
  [switch]$Json
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '_hive.ps1')

$result = [ordered]@{
  ok = $false
  checkedAt = (Get-Date).ToString('s')
  endpoint = ''
  brand = ''
  version = ''
  botCount = 0
  groupCount = 0
  knowledgeCount = 0
  checks = @()
  modelProbe = $null
  errors = @()
}

try {
  $base = Find-HiveEndpoint -Url $Url
  $result.endpoint = $base
  $status = Invoke-RestMethod -Uri ($base + '/hive/status') -TimeoutSec 5
  $result.brand = $status.brand
  $result.botCount = @($status.bots).Count

  try {
    $panel = Invoke-HivePanel -BaseUrl $base -Body @{ action = 'selfcheck' } -TimeoutSec 20
  } catch {
    throw "面板接口不可用（可能是旧版本插件）：$($_.Exception.Message)。重启 DSH 后再试。"
  }
  $result.version = $panel.version
  $result.groupCount = $panel.groupCount
  $result.knowledgeCount = $panel.knowledgeCount
  $result.checks = @($panel.checks)

  if ($ProbeModel) {
    Write-Host '正在发一条真实消息验证模型（最多 45 秒）...' -ForegroundColor DarkGray
    $probe = Invoke-HivePanel -BaseUrl $base -Body @{ action = 'probe' } -TimeoutSec 60
    $result.modelProbe = $probe
    $result.checks += [pscustomobject]@{
      id = 'model-probe'
      ok = ($probe.modelOk -eq $true)
      detail = if ($probe.modelOk) { "模型可用（$($probe.ms)ms）" } else { "模型未通过（offline=$($probe.offline)，回复=$($probe.reply)）" }
    }
  }

  $failed = @($result.checks | Where-Object { $_.ok -ne $true })
  $result.ok = ($failed.Count -eq 0)
  if (-not $result.ok) { $result.errors = @($failed | ForEach-Object { "$($_.id)：$($_.detail)" }) }
} catch {
  $result.errors = @($_.Exception.Message)
}

if ($Json) {
  $result | ConvertTo-Json -Depth 8
} else {
  Write-Host ''
  Write-Host '===== 工蜂自检 =====' -ForegroundColor Cyan
  if ($result.endpoint -ne '') { Write-Host "入口：$($result.endpoint)　版本：$($result.version)" }
  Write-Host "团队：$($result.botCount) 人　群：$($result.groupCount) 个　知识规则：$($result.knowledgeCount) 条"
  Write-Host ''
  foreach ($check in $result.checks) {
    $mark = if ($check.ok -eq $true) { '[通过]' } else { '[不通过]' }
    $color = if ($check.ok -eq $true) { 'Green' } else { 'Red' }
    Write-Host ("{0} {1} — {2}" -f $mark, $check.id, $check.detail) -ForegroundColor $color
  }
  if ($result.modelProbe -ne $null) {
    Write-Host ''
    Write-Host "模型自检回复：$($result.modelProbe.reply)"
  }
  Write-Host ''
  if ($result.ok) {
    Write-Host '结论：全部通过。' -ForegroundColor Green
  } else {
    Write-Host '结论：有不通过项，先别交付。' -ForegroundColor Red
    foreach ($err in $result.errors) { Write-Host "  - $err" -ForegroundColor Red }
    Write-Host '把上面原文整段复制给交付人，不要只发一句“报错了”。'
  }
}

if ($result.ok) { exit 0 } else { exit 1 }
