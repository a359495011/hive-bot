# 一键回滚：把 DS Bot 恢复成桌面 profile 的 bundle，恢复后再重启应用。
# 只改配置，不动任何数据（~/.dsh/bot 与 ds-bot 源码一直都在）。

$ErrorActionPreference = 'Stop'
$pj = Join-Path $env:DSH_HOME 'profiles\desktop\package.json'
$bak = "$pj.bak-20261201-replace-dsbot"

if (-not (Test-Path $bak)) { throw "找不到备份：$bak" }
Copy-Item $bak $pj -Force
Write-Host "已恢复：$pj"
Write-Host '现在运行 tools\restart-dsh.ps1 让 DS Bot 回来。'
