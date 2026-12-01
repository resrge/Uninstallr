<#
Builds the complete Windows x64 application and its Inno Setup installer.

  .\build-installer.cmd
  .\build-installer.cmd --no-pause
  .\build-installer.cmd --skip-dependencies --no-pause

An existing project .venv is reused. Otherwise a project .venv is created with
the selected Python. UNINSTALLR_PYTHON selects the base interpreter, while all
build-only Python dependencies are installed into the project .venv.
UNINSTALLR_ISCC can point to an existing Inno Setup 7.0+ ISCC.exe.
Both compiler editions can build this project's native x64 installer.

No GitHub push or release publication is performed by this script.
#>
[CmdletBinding()]
param([switch]$SkipDependencyInstall)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-BuildStep {
    param([Parameter(Mandatory = $true)][string]$Message)
    Write-Host ''
    Write-Host ('==> ' + $Message) -ForegroundColor Cyan
}

function Invoke-CheckedNative {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @(),
        [Parameter(Mandatory = $true)][string]$Label
    )
    & $FilePath @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw ($Label + ' failed with exit code ' + $LASTEXITCODE + '. No successful installer build is being reported.')
    }
}

function Assert-BuildPython {
    param([Parameter(Mandatory = $true)]$Info)
    if ($Info.implementation -ne 'CPython' -or $Info.platform -ne 'win32' -or
        $Info.bits -ne 64 -or $Info.machine -notin @('AMD64', 'x86_64') -or
        $Info.version[0] -ne 3 -or $Info.version[1] -lt 11 -or $Info.version[1] -gt 14) {
        throw 'This installer build requires 64-bit CPython 3.11 through 3.14 for x64 Windows. Select it with UNINSTALLR_PYTHON.'
    }
}

function Get-InnoCompilerVersionFromProcess {
    param([Parameter(Mandatory = $true)][string]$CompilerPath)

    # Some ISCC builds retain a zero-valued file-version resource. Query the
    # compiler without a script or output files instead of rejecting those builds.
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = $CompilerPath
    $startInfo.Arguments = '--version'
    $startInfo.WorkingDirectory = Split-Path -Parent $CompilerPath
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $startInfo.StandardOutputEncoding = [System.Text.Encoding]::UTF8
    $startInfo.StandardErrorEncoding = [System.Text.Encoding]::UTF8
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $startInfo
    $started = $false
    try {
        $started = $process.Start()
        if (-not $started) { return $null }
        # Drain both pipes concurrently so either stream cannot block the child.
        $stdoutTask = $process.StandardOutput.ReadToEndAsync()
        $stderrTask = $process.StandardError.ReadToEndAsync()
        if (-not $process.WaitForExit(10000)) { return $null }
        if (-not $stdoutTask.Wait(1000) -or -not $stderrTask.Wait(1000)) { return $null }
        $stdout = [string]$stdoutTask.Result
        $stderr = [string]$stderrTask.Result
        if ($stdout.Length -gt 65536 -or $stderr.Length -gt 65536) { return $null }

        if ($process.ExitCode -eq 0 -and $stderr.Trim().Length -eq 0) {
            # Inno 7.1+ prints the engine version alone. Preserve a prerelease
            # suffix in the label while sorting by its three/four numeric parts.
            $reportedVersion = $stdout.Trim()
            if ($reportedVersion.Length -gt 128) { return $null }
            $match = [regex]::Match($reportedVersion,
                '\A(?<numeric>(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*))?)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?\z')
            if (-not $match.Success) { return $null }
            $numeric = [version]$match.Groups['numeric'].Value
            $version = New-Object System.Version -ArgumentList @(
                $numeric.Major, $numeric.Minor, $numeric.Build,
                [Math]::Max(0, $numeric.Revision)
            )
            if ($version -lt [version]'7.0.0.0') { return $null }
            return @{ Version = $version; VersionLabel = $reportedVersion }
        }

        # Inno 7.0 has no --version option. Its exact banner identifies the
        # major version; never present a guessed patch version as a measured one.
        if ($process.ExitCode -eq 1 -and
            $stderr.Trim() -ceq 'Unknown option: --version' -and
            [regex]::IsMatch($stdout, '\AInno Setup 7(?: \(32-bit\))? Command-Line Compiler(?:\r?\n|\z)')) {
            return @{ Version = [version]'7.0.0.0'; VersionLabel = '7.x (exact version unavailable)' }
        }
        return $null
    }
    catch {
        # A missing dependency, unreadable output, or failed launch is not a
        # compiler match. Discovery can continue to another installed edition.
        return $null
    }
    finally {
        if ($started) {
            try {
                if (-not $process.HasExited) {
                    $process.Kill()
                    [void]$process.WaitForExit(1000)
                }
            }
            catch { }
        }
        $process.Dispose()
    }
}

function Get-CompilerCandidate {
    param([Parameter(Mandatory = $true)][string]$CandidatePath)
    # Path.IsPathRooted also accepts C:relative and \current-drive paths.
    # Require a drive root or a complete UNC share before inspecting an EXE.
    if ($CandidatePath -notmatch '^(?:[A-Za-z]:[\\/]|[\\/]{2}[^\\/]+[\\/][^\\/]+[\\/])' -or
        -not (Test-Path -LiteralPath $CandidatePath -PathType Leaf) -or
        [System.IO.Path]::GetFileName($CandidatePath) -ine 'ISCC.exe') {
        return $null
    }
    $item = Get-Item -LiteralPath $CandidatePath
    $version = $null
    try {
        $info = $item.VersionInfo
        if ($null -ne $info) {
            $version = New-Object System.Version -ArgumentList @(
                [int]$info.FileMajorPart, [int]$info.FileMinorPart,
                [int]$info.FileBuildPart, [int]$info.FilePrivatePart
            )
        }
    }
    catch { }
    if ($null -ne $version -and $version -ne [version]'0.0.0.0') {
        if ($version -lt [version]'7.0.0.0') { return $null }
        return @{ Path = $item.FullName; Version = $version; VersionLabel = $version.ToString() }
    }
    $reported = Get-InnoCompilerVersionFromProcess -CompilerPath $item.FullName
    if (-not $reported) { return $null }
    return @{ Path = $item.FullName; Version = $reported.Version; VersionLabel = $reported.VersionLabel }
}

function Find-InnoCompiler {
    if ($env:UNINSTALLR_ISCC) {
        $explicit = Get-CompilerCandidate -CandidatePath $env:UNINSTALLR_ISCC
        if (-not $explicit) {
            throw 'UNINSTALLR_ISCC must be the absolute path to an existing Inno Setup 7.0+ ISCC.exe, without extra command arguments.'
        }
        return $explicit
    }

    $paths = New-Object 'System.Collections.Generic.List[string]'
    # Check every PATH match: an older Inno 6 entry must not hide Inno 7.
    foreach ($onPath in @(Get-Command 'ISCC.exe' -All -CommandType Application -ErrorAction SilentlyContinue)) {
        if ($onPath) { $paths.Add($onPath.Source) }
    }
    $roots = @($env:ProgramW6432, $env:ProgramFiles, ${env:ProgramFiles(x86)})
    if ($env:LOCALAPPDATA) { $roots += (Join-Path $env:LOCALAPPDATA 'Programs') }
    foreach ($directory in $roots) {
        if (-not $directory) { continue }
        # Inno 7's per-user x86 edition includes the (32-bit) suffix.
        foreach ($name in @('Inno Setup 7', 'Inno Setup 7 (32-bit)')) {
            $paths.Add((Join-Path (Join-Path $directory $name) 'ISCC.exe'))
        }
    }

    # Look in both registry views, including a current-user Inno installation.
    foreach ($hive in @([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryHive]::LocalMachine)) {
        foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
            $baseKey = $null
            try {
                $baseKey = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
                foreach ($name in @('Inno Setup 7_is1', 'Inno Setup 7 (32-bit)_is1')) {
                    $subKey = $null
                    try {
                        $subKey = $baseKey.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\' + $name)
                        if ($subKey) {
                            $location = $subKey.GetValue('InstallLocation')
                            if ($location -is [string] -and $location) {
                                $paths.Add((Join-Path $location 'ISCC.exe'))
                            }
                        }
                    }
                    finally {
                        if ($subKey) { $subKey.Dispose() }
                    }
                }
            }
            catch [System.Security.SecurityException] { }
            catch [System.UnauthorizedAccessException] { }
            finally {
                if ($baseKey) { $baseKey.Dispose() }
            }
        }
    }

    $found = @()
    foreach ($candidate in ($paths | Select-Object -Unique)) {
        $compiler = Get-CompilerCandidate -CandidatePath $candidate
        if ($compiler) { $found += $compiler }
    }
    if (-not $found.Count) {
        throw 'Inno Setup 7.0 or newer was not found. Install Inno Setup 7 from https://jrsoftware.org/isdl.php, or set UNINSTALLR_ISCC to the full ISCC.exe path, then rerun the builder. Inno Setup 6 is not supported by this installer script.'
    }
    return $found | Sort-Object -Property Version -Descending | Select-Object -First 1
}

function Get-WindowsVersion {
    param([Parameter(Mandatory = $true)][string]$Version)
    $expression = '^(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)(?:-(?<prerelease>[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$'
    $match = [regex]::Match($Version, $expression)
    if (-not $match.Success) { throw 'package.json must contain a valid semantic version before building an installer.' }
    $revision = '0'
    $prerelease = $match.Groups['prerelease'].Value
    if ($prerelease) {
        $last = $prerelease.Split('.')[-1]
        if ($last -match '^\d+$') { $revision = $last }
    }
    $parts = @($match.Groups['major'].Value, $match.Groups['minor'].Value, $match.Groups['patch'].Value, $revision)
    foreach ($part in $parts) {
        $parsed = 0
        if (-not [int]::TryParse($part, [ref]$parsed) -or $parsed -lt 0 -or $parsed -gt 65535) {
            throw 'Each numeric Windows version component must be between 0 and 65535.'
        }
    }
    return ($parts -join '.')
}

$projectRoot = Split-Path -Parent $PSScriptRoot
$originalPythonOverride = $env:UNINSTALLR_PYTHON
$enteredProject = $false
$stagingDirectory = $null
$buildSucceeded = $false

try {
    if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitOperatingSystem) {
        throw 'Build the installer on Windows x64. No Windows installer can be produced on this host.'
    }
    . (Join-Path $PSScriptRoot 'python-tools.ps1')
    Push-Location -LiteralPath $projectRoot
    $enteredProject = $true

    Write-BuildStep 'Checking build tools before downloading dependencies'
    $node = Assert-UninstallrNode
    $nodePlatform = & $node -p "process.platform + '/' + process.arch"
    if ($LASTEXITCODE -ne 0 -or $nodePlatform.Trim() -ne 'win32/x64') {
        throw 'Use the x64 Windows build of Node.js to create this installer.'
    }
    $npm = Get-Command 'npm.cmd' -CommandType Application -ErrorAction SilentlyContinue
    if (-not $npm) { throw 'npm.cmd was not found. Install Node.js with npm and open a new terminal.' }
    $git = Get-Command 'git.exe' -CommandType Application -ErrorAction SilentlyContinue
    if (-not $git) { throw 'Git for Windows is required by the build verification tests. Install it from https://git-scm.com/downloads/win and open a new terminal.' }
    $compiler = Find-InnoCompiler
    $basePython = Get-UninstallrPython -ProjectRoot $projectRoot
    Assert-BuildPython -Info $basePython.Info

    $package = Get-Content -LiteralPath (Join-Path $projectRoot 'package.json') -Raw | ConvertFrom-Json
    $version = [string]$package.version
    $numericVersion = Get-WindowsVersion -Version $version
    $installerScript = Join-Path $projectRoot 'installer\Uninstallr.iss'
    if (-not (Test-Path -LiteralPath $installerScript -PathType Leaf)) { throw 'installer\Uninstallr.iss is missing. Extract the complete source project.' }
    if (-not (Test-Path -LiteralPath (Join-Path $projectRoot 'package-lock.json') -PathType Leaf)) { throw 'package-lock.json is missing. Restore the pinned dependency lock before building.' }
    Write-Host ('Uninstallr ' + $version + ' (Windows version ' + $numericVersion + ')')
    Write-Host ('Inno Setup ' + $compiler.VersionLabel + ': ' + $compiler.Path)
    Write-Host ('Base Python: ' + $basePython.Info.executable)

    $venvDirectory = Join-Path $projectRoot '.venv'
    $venvPython = Join-Path $venvDirectory 'Scripts\python.exe'
    if (-not (Test-Path -LiteralPath $venvPython -PathType Leaf)) {
        if ($SkipDependencyInstall) { throw 'The project .venv is missing. Run without --skip-dependencies first.' }
        if (Test-Path -LiteralPath $venvDirectory) { throw 'The existing .venv is incomplete. Rename it or repair it before building; it has not been overwritten.' }
        Write-BuildStep 'Creating the project Python environment'
        $basePrefix = @($basePython.Prefix)
        Invoke-CheckedNative -FilePath $basePython.Command -Arguments ($basePrefix + @('-m', 'venv', $venvDirectory)) -Label 'Python virtual environment creation'
    }

    # All later helper/test invocations resolve the same project interpreter.
    $env:UNINSTALLR_PYTHON = $venvPython
    $buildPython = Get-UninstallrPython -ProjectRoot $projectRoot
    Assert-BuildPython -Info $buildPython.Info
    $venvProbe = "import json,sys; print(json.dumps({'prefix':sys.prefix,'base':sys.base_prefix}))"
    $venvDataText = & $venvPython -I -B -c $venvProbe
    if ($LASTEXITCODE -ne 0) { throw 'The project Python environment could not be inspected.' }
    $venvData = $venvDataText | ConvertFrom-Json
    $reportedPrefix = [System.IO.Path]::GetFullPath([string]$venvData.prefix).TrimEnd([System.IO.Path]::DirectorySeparatorChar)
    $expectedPrefix = [System.IO.Path]::GetFullPath($venvDirectory).TrimEnd([System.IO.Path]::DirectorySeparatorChar)
    if ($reportedPrefix -ine $expectedPrefix -or $venvData.prefix -eq $venvData.base) {
        throw 'The project .venv is not an isolated virtual environment. No Python packages were installed.'
    }
    Write-Host ('Build Python: ' + $buildPython.Info.executable)

    if (-not $SkipDependencyInstall) {
        Write-BuildStep 'Installing pinned dependencies into this project'
        Invoke-CheckedNative -FilePath $venvPython -Arguments @('-m', 'pip', 'install', '--disable-pip-version-check', '-r', (Join-Path $projectRoot 'requirements-build.txt')) -Label 'Python build dependencies'
        Invoke-CheckedNative -FilePath $npm.Source -Arguments @('ci') -Label 'npm ci'
    }
    else {
        foreach ($requiredPackage in @('node_modules\electron\package.json', 'node_modules\@electron\packager\package.json')) {
            if (-not (Test-Path -LiteralPath (Join-Path $projectRoot $requiredPackage) -PathType Leaf)) {
                throw 'Project dependencies are missing. Run without --skip-dependencies first.'
            }
        }
        Write-BuildStep 'Reusing existing project dependencies'
    }

    Write-BuildStep 'Running application and helper tests'
    Invoke-CheckedNative -FilePath $npm.Source -Arguments @('test') -Label 'Application tests'

    Write-BuildStep 'Rebuilding the Windows helper with the selected Python'
    # Always rebuild here, including after an interpreter or dependency change.
    & (Join-Path $PSScriptRoot 'build-helper.ps1')

    Write-BuildStep 'Packaging the complete Windows application'
    Invoke-CheckedNative -FilePath $npm.Source -Arguments @('run', 'build:win') -Label 'Portable Windows packaging'
    $portableDirectory = Join-Path $projectRoot 'dist\Uninstallr-win32-x64'
    foreach ($relative in @('Uninstallr.exe', 'resources\app.asar', 'resources\helper\uninstallr-helper.exe')) {
        if (-not (Test-Path -LiteralPath (Join-Path $portableDirectory $relative) -PathType Leaf)) {
            throw ('The portable package is incomplete: ' + $relative)
        }
    }
    if (-not (Test-Path -LiteralPath (Join-Path $portableDirectory 'resources\helper\_internal') -PathType Container)) {
        throw 'The portable package is missing the Python helper runtime.'
    }

    Write-BuildStep 'Compiling the Inno Setup installer'
    $outputDirectory = Join-Path $projectRoot 'dist\installer'
    [System.IO.Directory]::CreateDirectory($outputDirectory) | Out-Null
    $stagingDirectory = Join-Path $outputDirectory ('.staging-' + [guid]::NewGuid().ToString('N'))
    [System.IO.Directory]::CreateDirectory($stagingDirectory) | Out-Null
    $setupBaseName = 'Uninstallr-' + $version + '-Setup-x64'
    $setupFileName = $setupBaseName + '.exe'
    # /D works in Inno 7.0 and 7.1; the --define alias was added in 7.1.
    $compilerArguments = @(
        ('/DAppVersion=' + $version),
        ('/DAppVersionNumeric=' + $numericVersion),
        ('/DSourceDir=' + $portableDirectory),
        ('/DOutputDir=' + $stagingDirectory),
        ('/DSetupBaseName=' + $setupBaseName),
        $installerScript
    )
    Invoke-CheckedNative -FilePath $compiler.Path -Arguments $compilerArguments -Label 'Inno Setup compilation'
    $stagedInstaller = Join-Path $stagingDirectory $setupFileName
    if (-not (Test-Path -LiteralPath $stagedInstaller -PathType Leaf) -or (Get-Item -LiteralPath $stagedInstaller).Length -le 0) {
        throw 'The compiler did not produce the expected nonempty installer EXE.'
    }

    Write-BuildStep 'Writing release checksum and update manifest'
    $sha256 = (Get-FileHash -LiteralPath $stagedInstaller -Algorithm SHA256).Hash.ToLowerInvariant()
    $sizeBytes = (Get-Item -LiteralPath $stagedInstaller).Length
    $manifest = [ordered]@{
        schemaVersion = 1
        version = $version
        platform = 'win32'
        arch = 'x64'
        file = $setupFileName
        sha256 = $sha256
        size = $sizeBytes
    }
    $stagedChecksum = Join-Path $stagingDirectory ($setupFileName + '.sha256')
    $stagedManifest = Join-Path $stagingDirectory 'latest.json'
    $utf8WithoutBom = New-Object System.Text.UTF8Encoding -ArgumentList $false
    [System.IO.File]::WriteAllText($stagedChecksum, ($sha256 + '  ' + $setupFileName + "`r`n"), [System.Text.Encoding]::ASCII)
    [System.IO.File]::WriteAllText($stagedManifest, (($manifest | ConvertTo-Json -Depth 4) + "`n"), $utf8WithoutBom)

    $finalInstaller = Join-Path $outputDirectory $setupFileName
    $finalChecksum = Join-Path $outputDirectory ($setupFileName + '.sha256')
    $finalManifest = Join-Path $outputDirectory 'latest.json'
    Move-Item -LiteralPath $stagedInstaller -Destination $finalInstaller -Force
    Move-Item -LiteralPath $stagedChecksum -Destination $finalChecksum -Force
    # Publish the manifest last so it does not point at an unavailable new EXE.
    Move-Item -LiteralPath $stagedManifest -Destination $finalManifest -Force
    $buildSucceeded = $true

    Write-Host ''
    Write-Host 'Installer build completed.' -ForegroundColor Green
    Write-Host ('Installer: ' + $finalInstaller)
    Write-Host ('Checksum:  ' + $finalChecksum)
    Write-Host ('Updates:   ' + $finalManifest)
    Write-Host ('SHA-256:   ' + $sha256)
    Write-Host 'The EXE is unsigned. Windows installation and application checks are documented in docs\WINDOWS-VALIDATION.md.'
}
catch {
    Write-Host ''
    Write-Host ('BUILD FAILED: ' + $_.Exception.Message) -ForegroundColor Red
}
finally {
    $env:UNINSTALLR_PYTHON = $originalPythonOverride
    if ($stagingDirectory -and (Test-Path -LiteralPath $stagingDirectory)) {
        Remove-Item -LiteralPath $stagingDirectory -Recurse -Force -ErrorAction SilentlyContinue
    }
    if ($enteredProject) { Pop-Location }
}

if ($buildSucceeded) { exit 0 }
exit 1
