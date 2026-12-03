# 每周离线备份：把整仓（含全部历史）打成一个 bundle 文件。
# 用法: pwsh -NoProfile -File tools\backup-bundle.ps1 [-Dest D:\hive-backups] [-Keep 8]
param(
  [string]$Dest = 'D:\deepseekH\_bundles',
  [int]$Keep = 8
)
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
New-Item -ItemType Directory -Force -Path $Dest | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'
$out = Join-Path $Dest "hive-bot-$stamp.bundle"
Push-Location $repo
try {
  $head = (git rev-parse --short HEAD).Trim()
  git bundle create $out --all | Out-Null
  if ($LASTEXITCODE -ne 0) { throw "git bundle 失败（退出码 $LASTEXITCODE）" }
} finally {
  Pop-Location
}
$file = Get-Item $out
$sha = (Get-FileHash $out -Algorithm SHA256).Hash.Substring(0, 16)
"BACKUP_OK path=$out bytes=$($file.Length) head=$head sha256=$sha"
$old = Get-ChildItem $Dest -Filter 'hive-bot-*.bundle' | Sort-Object LastWriteTime -Descending | Select-Object -Skip $Keep
if ($old) {
  $old | Remove-Item -Force
  "PRUNED=$($old.Count)"
}
