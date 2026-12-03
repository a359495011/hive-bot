# Hive 交付脚本共用函数（被自检 / 操作面板 dot-source）
# 只做三件事：找入口、读 token、调面板。不写业务。

function Get-HiveHome {
  if ($env:DSH_HOME) { return $env:DSH_HOME }
  return (Join-Path $env:USERPROFILE '.dsh')
}

function Find-HiveEndpoint {
  param([string]$Url)

  if ($Url -ne '') {
    $probe = Invoke-RestMethod -Uri ($Url.TrimEnd('/') + '/hive/status') -TimeoutSec 3
    if (-not $probe.brand) { throw "这个地址不是 Hive：$Url" }
    return $Url.TrimEnd('/')
  }

  $procs = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -like '*DeepSeek*' })
  if ($procs.Count -eq 0) { throw 'DSH 没在运行。先打开 DeepSeek Harness，再跑这个脚本。' }
  $pids = @($procs | Select-Object -ExpandProperty Id)
  $ports = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
    Where-Object { $pids -contains $_.OwningProcess } |
    Select-Object -ExpandProperty LocalPort -Unique)

  foreach ($port in $ports) {
    try {
      $r = Invoke-RestMethod -Uri "http://127.0.0.1:$port/hive/status" -TimeoutSec 2
      if ($r.brand) { return "http://127.0.0.1:$port" }
    } catch { }
  }
  throw 'DSH 在跑，但没找到 Hive 路由。确认插件已安装并重启过 DSH。'
}

function Get-HiveToken {
  $file = Join-Path (Get-HiveHome) 'hivebot\panel.token'
  if (-not (Test-Path -LiteralPath $file)) {
    throw "找不到面板 token：$file。重启一次 DSH 让插件生成它。"
  }
  return (Get-Content -LiteralPath $file -Raw).Trim()
}

function Invoke-HivePanel {
  param(
    [Parameter(Mandatory = $true)][string]$BaseUrl,
    [Parameter(Mandatory = $true)][hashtable]$Body,
    [int]$TimeoutSec = 60
  )
  $token = Get-HiveToken
  $json = $Body | ConvertTo-Json -Depth 8 -Compress
  $bytes = [System.Text.Encoding]::UTF8.GetBytes($json)
  return Invoke-RestMethod -Uri ($BaseUrl + '/hive/panel') -Method Post `
    -Headers @{ 'x-hive-token' = $token } `
    -ContentType 'application/json; charset=utf-8' `
    -Body $bytes -TimeoutSec $TimeoutSec
}
