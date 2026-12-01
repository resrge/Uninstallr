<#
Build Uninstallr and publish its source and installer to resrge/Uninstallr.
The .cmd launcher supplies the account and repository explicitly.

  .\build-installer.cmd
  .\build-installer.cmd --skip-dependencies
  .\build-installer.cmd --local-only
  .\build-installer.cmd --publish-only

GitHub preparation checks credentials and records the source being built.
Remote creation, pushes, and release publication happen only after a successful
Windows build. A failed publication can be retried with --publish-only while
the source and generated release files remain unchanged.
#>
[CmdletBinding()]
param(
    [switch]$SkipDependencyInstall,
    [switch]$LocalOnly,
    [switch]$PublishOnly,
    [string]$GitHubOwner = 'resrge',
    [string]$GitHubRepository = 'Uninstallr'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$enteredProject = $false
$installerBuilt = $false
$workflowSucceeded = $false

function Invoke-GitHubStage {
    param([Parameter(Mandatory = $true)][string]$Stage)
    & $node $publisher $Stage --owner $GitHubOwner --repo $GitHubRepository
    if ($LASTEXITCODE -ne 0) {
        throw ('GitHub stage "' + $Stage + '" failed with exit code ' + $LASTEXITCODE + '.')
    }
}

try {
    if ($LocalOnly -and $PublishOnly) {
        throw '--local-only and --publish-only cannot be used together.'
    }
    if ($PublishOnly -and $SkipDependencyInstall) {
        throw '--publish-only does not rebuild dependencies; omit --skip-dependencies.'
    }
    if ($env:OS -ne 'Windows_NT') {
        throw 'Run build-installer.cmd on Windows.'
    }
    Push-Location -LiteralPath $projectRoot
    $enteredProject = $true
    . (Join-Path $PSScriptRoot 'rust-tools.ps1')
    $node = Assert-UninstallrNode
    $publisher = Join-Path $PSScriptRoot 'publish-github.cjs'

    if ($PublishOnly) {
        Write-Host ('Publishing the verified completed build to ' + $GitHubOwner + '/' + $GitHubRepository) -ForegroundColor Cyan
        Invoke-GitHubStage -Stage 'publish'
    }
    else {
        & $node (Join-Path $PSScriptRoot 'migrate-helper-source.cjs')
        if ($LASTEXITCODE -ne 0) { throw 'Obsolete helper source migration failed.' }
        # Synchronize the canonical version before prepare fingerprints source.
        # Publication retries intentionally do not change any receipt input.
        & $node (Join-Path $PSScriptRoot 'sync-helper-version.cjs')
        if ($LASTEXITCODE -ne 0) { throw 'Rust helper version synchronization failed.' }
        if (-not $LocalOnly) {
            Write-Host ('Build and publish target: https://github.com/' + $GitHubOwner + '/' + $GitHubRepository) -ForegroundColor Cyan
            Write-Host 'A missing repository will be created as public for tokenless application updates.'
            Invoke-GitHubStage -Stage 'prepare'
        }

        # Use a child process because the build-only script returns an explicit
        # process exit code. All output remains visible in the original window.
        $powershell = (Get-Process -Id $PID).Path
        if (-not $powershell -or -not (Test-Path -LiteralPath $powershell -PathType Leaf)) {
            throw 'The running PowerShell executable could not be resolved.'
        }
        $buildArguments = @()
        if ($SkipDependencyInstall) { $buildArguments += '-SkipDependencyInstall' }
        & $powershell -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot 'build-installer.ps1') @buildArguments
        if ($LASTEXITCODE -ne 0) {
            throw ('Windows installer build failed with exit code ' + $LASTEXITCODE + '. GitHub publication was not started.')
        }
        $installerBuilt = $true

        if (-not $LocalOnly) {
            Invoke-GitHubStage -Stage 'record-build'
            Invoke-GitHubStage -Stage 'publish'
        }
    }
    $workflowSucceeded = $true
}
catch {
    Write-Host ''
    Write-Host ('BUILD/PUBLISH FAILED: ' + $_.Exception.Message) -ForegroundColor Red
    if ($installerBuilt) {
        Write-Host 'The installer files are still in dist\installer. Read the publication error before retrying.'
    }
}
finally {
    if ($enteredProject) { Pop-Location }
}

if ($workflowSucceeded) { exit 0 }
exit 1
