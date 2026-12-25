#!/usr/bin/env pwsh
$ErrorActionPreference = "Stop"

try {
  [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
  $OutputEncoding = [System.Text.Encoding]::UTF8
} catch {}

try {
  if ($Host.UI -and $Host.UI.RawUI) {
    $Host.UI.RawUI.WindowTitle = "RepoSpace Studio"
  }
} catch {}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  if ($env:ProgramFiles) {
    $defaultNodeDir = Join-Path $env:ProgramFiles "nodejs"
    if (Test-Path (Join-Path $defaultNodeDir "node.exe")) {
      $env:PATH = "$defaultNodeDir;$env:PATH"
    }
  }
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Host ""
  Write-Host "[RepoSpace] Node.js was not found on PATH." -ForegroundColor Red
  Write-Host "Required: Node.js 22.18+ (22.x), 24.x, or 26.x"
  Write-Host "  - Download installer : https://nodejs.org/"
  Write-Host "  - Or install via CLI : winget install OpenJS.NodeJS.LTS"
  exit 1
}

$scriptPath = Join-Path $PSScriptRoot "scripts\start_studio.mjs"
& node -- $scriptPath @args
exit $LASTEXITCODE
