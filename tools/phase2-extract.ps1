# phase2-extract.ps1 — 从脱敏 payload JSONL 中提取 model 与首条 user 文本
param(
  [Parameter(Mandatory = $true)][string]$Payload,
  [Parameter(Mandatory = $true)][string]$Out
)
$ErrorActionPreference = 'Stop'
$rows = @()
$n = 0
foreach ($line in Get-Content -LiteralPath $Payload -Encoding UTF8) {
  if ($line.Trim() -eq '') { continue }
  try { $o = $line | ConvertFrom-Json } catch { continue }
  if ($o.method -ne 'POST') { continue }
  $n += 1
  $body = [string]$o.body
  $m = [regex]::Match($body, '"model"\s*:\s*"([^"]+)"')
  $model = if ($m.Success) { $m.Groups[1].Value } else { '' }
  $um = [regex]::Match($body, '"role"\s*:\s*"user"\s*,\s*"content"\s*:\s*\[\s*\{\s*"type"\s*:\s*"text"\s*,\s*"text"\s*:\s*"((?:\\.|[^"\\])*)"', 'Singleline')
  $text = ''
  if ($um.Success) {
    try { $text = [regex]::Unescape($um.Groups[1].Value) } catch { $text = $um.Groups[1].Value }
  }
  $flat = $text.Replace([char]10, ' ').Replace([char]13, ' ')
  $rows += [pscustomobject]@{
    n         = $n
    model     = $model
    keyHeader = [string]$o.headers.'x-api-key'
    userLen   = $text.Length
    userHead  = $flat.Substring(0, [Math]::Min(90, $flat.Length))
    userText  = if ($text.Length -le 1200) { $text } else { $text.Substring(0, 1200) + '…[truncated]' }
  }
}
$rows | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $Out -Encoding UTF8
$rows | Format-Table -AutoSize
