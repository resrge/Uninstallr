[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'This setup script is for Windows. Other systems can use npm install and npm run demo.' }
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'python-tools.ps1')
$nodeCommand = Assert-UninstallrNode
$python = Get-UninstallrPython -ProjectRoot $projectRoot
$npm = Get-Command 'npm.cmd' -CommandType Application -ErrorAction SilentlyContinue
if (-not $npm) { throw 'npm.cmd was not found. Reinstall Node.js with npm included.' }

Write-Host ('Python: ' + $python.Info.executable)
Write-Host 'Installing the project dependencies...'
Push-Location -LiteralPath $projectRoot
try {
    if (Test-Path -LiteralPath (Join-Path $projectRoot 'package-lock.json')) {
        & $npm.Source ci
    }
    else {
        & $npm.Source install
    }
    if ($LASTEXITCODE -ne 0) { throw 'npm dependency installation failed. Review the output above.' }
    & $nodeCommand (Join-Path $PSScriptRoot 'doctor.cjs')
    if ($LASTEXITCODE -ne 0) { throw 'The environment checks need attention before starting the application.' }
}
finally {
    Pop-Location
}
Write-Host 'Ready. Run npm start for your Windows applications, or npm run demo for sample data.'
