[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') { throw 'Build the Windows release helper on x64 Windows with the MSVC Rust toolchain.' }
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'rust-tools.ps1')
$node = Assert-UninstallrNode
$toolchain = Assert-UninstallrRust -ProjectRoot $projectRoot
Write-Host ('Rust ' + $toolchain.version + ': ' + $toolchain.host)
Push-Location -LiteralPath $projectRoot
try {
    & $node (Join-Path $PSScriptRoot 'build-helper.cjs') --windows-release
    if ($LASTEXITCODE -ne 0) { throw 'The Rust helper build failed. No new helper resource was published.' }
}
finally {
    Pop-Location
}
