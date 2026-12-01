[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if ($env:OS -ne 'Windows_NT') {
    throw 'Build the Windows helper on Windows. PyInstaller does not cross-compile Windows executables.'
}
$projectRoot = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'python-tools.ps1')
$python = Get-UninstallrPython -ProjectRoot $projectRoot
$pythonPrefix = @($python.Prefix)
if ($python.Info.implementation -ne 'CPython' -or $python.Info.platform -ne 'win32' -or $python.Info.bits -ne 64 -or $python.Info.machine -notin @('AMD64', 'x86_64')) {
    throw 'The portable Windows x64 build requires 64-bit CPython for x64 Windows.'
}
if ($python.Info.version[1] -gt 14) {
    throw 'This build is scoped to CPython 3.11 through 3.14. Select a supported interpreter with UNINSTALLR_PYTHON.'
}
$pyInstallerProbe = "import importlib.util; spec=importlib.util.find_spec('PyInstaller'); print('missing' if spec is None else __import__('PyInstaller').__version__)"
$pyInstallerVersion = & $python.Command @pythonPrefix -I -B -c $pyInstallerProbe 2>$null
if ($LASTEXITCODE -ne 0 -or -not $pyInstallerVersion -or $pyInstallerVersion.Trim() -ne '6.22.3') {
    throw 'This build requires PyInstaller 6.22.3 in the selected Python environment. Install requirements-build.txt with that interpreter, then retry.'
}

$buildRoot = Join-Path $projectRoot 'build'
$pythonOutput = Join-Path $buildRoot 'python'
$specOutput = Join-Path $buildRoot 'spec'
$workOutput = Join-Path $buildRoot 'pyinstaller'
$versionOutput = Join-Path $buildRoot 'generated'
$resourcesRoot = Join-Path $buildRoot 'resources'
$helperResource = Join-Path $resourcesRoot 'helper'
New-Item -ItemType Directory -Path $specOutput, $resourcesRoot -Force | Out-Null

# The generated module stays under build/, so npm version is the only release
# version edit. Development reads package.json; frozen code reads this module.
$packageVersion = & $python.Command @pythonPrefix -I -B (Join-Path $PSScriptRoot 'stamp-helper-version.py') (Join-Path $projectRoot 'package.json') $versionOutput
if ($LASTEXITCODE -ne 0 -or -not $packageVersion) {
    throw 'The canonical package version could not be stamped into the helper build.'
}
$packageVersion = $packageVersion.Trim()

$buildArguments = @(
    '-m', 'PyInstaller',
    '--noconfirm', '--clean', '--onedir', '--console', '--noupx',
    '--name', 'uninstallr-helper',
    '--distpath', $pythonOutput,
    '--workpath', $workOutput,
    '--specpath', $specOutput,
    '--paths', (Join-Path $projectRoot 'helper'),
    '--paths', $versionOutput,
    '--hidden-import', '_uninstallr_build_version',
    (Join-Path $projectRoot 'helper\main.py')
)
Push-Location -LiteralPath $projectRoot
try {
    & $python.Command @pythonPrefix @buildArguments
    if ($LASTEXITCODE -ne 0) { throw 'PyInstaller failed. No portable application was built.' }
    $generatedHelper = Join-Path $pythonOutput 'uninstallr-helper'
    if (-not (Test-Path -LiteralPath (Join-Path $generatedHelper 'uninstallr-helper.exe') -PathType Leaf)) {
        throw 'PyInstaller did not create the expected helper executable.'
    }
    $reportedVersion = & (Join-Path $generatedHelper 'uninstallr-helper.exe') --version
    if ($LASTEXITCODE -ne 0 -or -not $reportedVersion -or $reportedVersion.Trim() -ne $packageVersion) {
        throw 'The frozen helper did not report the expected package version. No helper resource was published.'
    }
    # Replace only this project's generated helper directory; source files are untouched.
    if (Test-Path -LiteralPath $helperResource) {
        Remove-Item -LiteralPath $helperResource -Recurse -Force
    }
    Copy-Item -LiteralPath $generatedHelper -Destination $helperResource -Recurse
    $sourceHashes = @{}
    $sourceRoot = Join-Path $projectRoot 'helper'
    foreach ($file in (Get-ChildItem -LiteralPath $sourceRoot -Filter '*.py' -File -Recurse)) {
        $relative = $file.FullName.Substring($sourceRoot.Length + 1).Replace('\', '/')
        $sourceHashes[$relative] = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
    $buildInfo = @{ files = $sourceHashes; version = $packageVersion; pyinstaller = '6.22.3'; python = ($python.Info.version -join '.') }
    $buildInfo | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $helperResource 'build-info.json') -Encoding UTF8
}
finally {
    Pop-Location
}
Write-Host ('Helper built: ' + (Join-Path $helperResource 'uninstallr-helper.exe'))
Write-Host 'The adjacent _internal directory must remain with this executable.'
