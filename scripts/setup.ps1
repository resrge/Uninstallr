[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This setup script is for Windows. Other systems can install the pinned Rust toolchain, then use npm ci and npm run demo.' }
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'rust-tools.ps1')
$nodeCommand = Assert-UninstallrNode
$npm = Get-Command 'npm.cmd' -CommandType Application -ErrorAction SilentlyContinue
if (-not $npm) { throw 'npm.cmd was not found. Reinstall Node.js with npm included.' }
if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'package-lock.json') -PathType Leaf)) {
    throw 'package-lock.json is missing. Restore the committed dependency lock before setup.'
}
Push-Location -LiteralPath $projectRoot
try {
    $toolchain = Assert-UninstallrRust -ProjectRoot $projectRoot
    Write-Host ('Rust ' + $toolchain.version + ': ' + $toolchain.host)
    Write-Host 'Installing the project dependencies...'
    & $npm.Source ci
    if ($LASTEXITCODE -ne 0) { throw 'npm dependency installation failed. Review the output above.' }
    & $nodeCommand (Join-Path $PSScriptRoot 'build-helper.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'The development Rust helper could not be built. Review the output above.' }
    & $nodeCommand (Join-Path $PSScriptRoot 'doctor.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'The environment checks need attention before starting the application.' }
}
finally {
    Pop-Location
}
Write-Host 'Ready. Run npm start for your Windows applications, or npm run demo for sample data.'
