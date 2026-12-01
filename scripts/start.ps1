[CmdletBinding()]
param([switch]$Demo)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This launcher is for Windows. Use npm run demo on other systems.' }
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'rust-tools.ps1')
$null = Assert-UninstallrNode
$npm = Get-Command 'npm.cmd' -CommandType Application -ErrorAction SilentlyContinue
if (-not $npm) { throw 'npm.cmd was not found. Install Node.js and reopen PowerShell.' }
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'node_modules\electron\package.json'))) {
    throw 'Dependencies are missing. Run .\scripts\setup.ps1 or npm ci first.'
}
Push-Location -LiteralPath $projectRoot
try {
    # npm's prestart/predemo hook builds the Rust executable before Electron.
    if ($Demo) { & $npm.Source run demo }
    else { & $npm.Source start }
    if ($LASTEXITCODE -ne 0) { throw 'Uninstallr exited with an error. Review the output above.' }
}
finally {
    Pop-Location
}
