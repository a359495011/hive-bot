# scan-secrets.ps1 —— 推送前的密钥/凭据扫描（只读，不改文件）
#
# 用法：
#   pwsh -NoProfile -File tools/scan-secrets.ps1            # 扫工作区（排除 .git、node_modules）
#   pwsh -NoProfile -File tools/scan-secrets.ps1 -Staged    # 只扫已暂存文件（pre-commit 用）
#
# 退出码：0 = 干净；1 = 有命中（禁止推送/提交）

param([switch]$Staged)

$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot

$patterns = [ordered]@{
  'OpenAI/DeepSeek Key' = 'sk-[A-Za-z0-9_\-]{20,}'
  'GitHub PAT (classic)' = 'ghp_[A-Za-z0-9]{36}'
  'GitHub PAT (fine)'   = 'github_pat_[A-Za-z0-9_]{20,}'
  'AWS Access Key'      = 'AKIA[0-9A-Z]{16}'
  '私钥头'              = '-----BEGIN [A-Z ]*PRIVATE KEY-----'
  'Bearer Token'        = 'Bearer\s+[A-Za-z0-9\-\._~\+/]{20,}'
  '密码/密钥字段'       = '(?i)"(password|passwd|api[_-]?key|secret|token)"\s*:\s*"[^"]{8,}"'
}

# 收集待扫文件（不依赖 git 输出捕获，避开沙箱管道限制）
if ($Staged) {
  # 用 git 自己的 --output 写清单，避免 PowerShell 重定向原生命令（沙箱下会走管道被拒）
  $listFile = Join-Path $env:TEMP "dsh-staged-$([guid]::NewGuid().ToString('N')).txt"
  git -C $repo diff --cached --name-only --diff-filter=ACM --output=$listFile
  $targets = @()
  if (Test-Path -LiteralPath $listFile) {
    foreach ($rel in Get-Content -LiteralPath $listFile) {
      if ([string]::IsNullOrWhiteSpace($rel)) { continue }
      $full = Join-Path $repo $rel
      if (Test-Path -LiteralPath $full) { $targets += Get-Item -LiteralPath $full }
    }
    Remove-Item -LiteralPath $listFile -Force -ErrorAction SilentlyContinue
  }
} else {
  $targets = Get-ChildItem -LiteralPath $repo -Recurse -File -ErrorAction SilentlyContinue |
    Where-Object { $_.FullName -notmatch '\\\.git\\' -and $_.FullName -notmatch '\\node_modules\\' }
}

"扫描文件数: $($targets.Count)"
$hits = 0
$scanned = 0
foreach ($f in $targets) {
  if ($f.Length -gt 16MB) { "跳过（>16MB）: $($f.FullName)"; continue }
  $scanned += 1
  $text = Get-Content -LiteralPath $f.FullName -Raw -ErrorAction SilentlyContinue
  if ($null -eq $text) { continue }
  foreach ($name in $patterns.Keys) {
    $m = [regex]::Matches($text, $patterns[$name])
    if ($m.Count -gt 0) {
      $hits += $m.Count
      $rel = $f.FullName.Replace($repo + '\', '')
      "⛔ $rel : $name → $($m.Count) 处"
    }
  }
}

# 文件名黑名单
$badNames = $targets | Where-Object { $_.Name -match '^\.credentials|\.pem$|\.key$|^id_rsa|^\.env$|\.p12$|\.pfx$' }
foreach ($b in $badNames) { "⛔ 敏感文件名: $($b.FullName)"; $hits += 1 }

"实际读入: $scanned  总命中: $hits"
if ($hits -gt 0) {
  "❌ 发现潜在凭据，禁止提交/推送。"
  exit 1
}
"✅ 干净"
exit 0
