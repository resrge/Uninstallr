Set-StrictMode -Version Latest

function Assert-UninstallrNode {
    $command = Get-Command 'node.exe' -CommandType Application -ErrorAction SilentlyContinue
    if (-not $command) { throw 'Node.js 22.12.0 or newer is required. Install it and reopen PowerShell.' }
    $versionText = & $command.Source --version
    if ($LASTEXITCODE -ne 0) { throw 'Node.js could not be started.' }
    $nodeVersion = [version]$versionText.Trim().TrimStart('v')
    if ($nodeVersion -lt [version]'22.12.0') { throw 'Node.js 22.12.0 or newer is required.' }
    return $command.Source
}

function Assert-UninstallrRust {
    param([Parameter(Mandatory = $true)][string]$ProjectRoot)

    if ($env:OS -ne 'Windows_NT' -or -not [Environment]::Is64BitOperatingSystem) {
        throw 'The Windows helper requires x64 Windows, Rust with the MSVC target, and Microsoft C++ Build Tools with a Windows SDK.'
    }
    $node = Assert-UninstallrNode
    # The probe compiles a tiny program, exercising rustc's real linker and SDK
    # discovery even outside a Visual Studio Developer Command Prompt. It does
    # not install tools or change the machine/user PATH or registry.
    $output = & $node (Join-Path $ProjectRoot 'scripts\build-helper.cjs') --check-toolchain
    if ($LASTEXITCODE -ne 0) {
        throw 'The Rust / MSVC toolchain check failed. Follow the installation instructions above, then reopen the terminal and retry.'
    }
    return ($output | ConvertFrom-Json)
}
