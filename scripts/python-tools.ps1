Set-StrictMode -Version Latest

function Get-UninstallrPython {
    param([Parameter(Mandatory = $true)][string]$ProjectRoot)

    $candidates = @()
    if ($env:UNINSTALLR_PYTHON) {
        if (-not [System.IO.Path]::IsPathRooted($env:UNINSTALLR_PYTHON) -or -not (Test-Path -LiteralPath $env:UNINSTALLR_PYTHON -PathType Leaf)) {
            throw 'UNINSTALLR_PYTHON must be the full path to an existing python.exe.'
        }
        $candidates += @{ Command = $env:UNINSTALLR_PYTHON; Prefix = @() }
    }
    else {
        $localPython = Join-Path $ProjectRoot '.venv\Scripts\python.exe'
        if (Test-Path -LiteralPath $localPython -PathType Leaf) {
            $candidates += @{ Command = $localPython; Prefix = @() }
        }
        else {
            foreach ($name in @('py.exe', 'python.exe')) {
                $command = Get-Command $name -CommandType Application -ErrorAction SilentlyContinue
                if ($command) {
                    $prefix = @()
                    if ($name -eq 'py.exe') { $prefix = @('-3') }
                    $candidates += @{ Command = $command.Source; Prefix = $prefix }
                }
            }
        }
    }

    foreach ($candidate in $candidates) {
        try {
            $prefix = @($candidate.Prefix)
            # Python uses single quotes so Windows PowerShell 5.1's legacy native
            # argument handling cannot strip the string literals.
            $probeCode = "import json,platform,struct,sys; print(json.dumps({'version':list(sys.version_info[:3]),'implementation':platform.python_implementation(),'platform':sys.platform,'bits':struct.calcsize('P')*8,'machine':platform.machine(),'executable':sys.executable}))"
            $output = & $candidate.Command @prefix -I -B -c $probeCode 2>$null
            if ($LASTEXITCODE -ne 0) { continue }
            $info = $output | ConvertFrom-Json
            if ($info.version[0] -ne 3 -or $info.version[1] -lt 11) { continue }
            return @{ Command = $candidate.Command; Prefix = $prefix; Info = $info }
        }
        catch {
            continue
        }
    }
    throw 'The selected Python interpreter is unavailable or older than 3.11. Install 64-bit CPython, or set UNINSTALLR_PYTHON to the full python.exe path.'
}

function Assert-UninstallrNode {
    $command = Get-Command 'node.exe' -CommandType Application -ErrorAction SilentlyContinue
    if (-not $command) { throw 'Node.js 22.12.0 or newer is required. Install it and reopen PowerShell.' }
    $versionText = & $command.Source --version
    if ($LASTEXITCODE -ne 0) { throw 'Node.js could not be started.' }
    $nodeVersion = [version]$versionText.Trim().TrimStart('v')
    if ($nodeVersion -lt [version]'22.12.0') { throw 'Node.js 22.12.0 or newer is required.' }
    return $command.Source
}
