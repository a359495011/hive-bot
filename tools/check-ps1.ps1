# 用当前 PowerShell（客户机器默认 5.1）解析所有 .ps1，确认没有语法错误。
$root = $PSScriptRoot
if (-not $root) { $root = Split-Path -Parent $MyInvocation.MyCommand.Path }
$bad = 0
Get-ChildItem (Join-Path $root '*.ps1') | ForEach-Object {
  $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$null, [ref]$errors)
  if ($errors.Count -gt 0) {
    $bad++
    Write-Host ("FAIL {0} :: {1}" -f $_.Name, $errors[0].Message)
  } else {
    Write-Host ("OK   {0}" -f $_.Name)
  }
}
Write-Host ("PSVersion={0} bad={1}" -f $PSVersionTable.PSVersion, $bad)
if ($bad -gt 0) { exit 1 }
