# Build with Inno Setup 7

The installer now requires **Inno Setup 7.0 or newer** and explicitly generates a native x64 Setup executable. The application target remains Windows 11 x64.

## Build

Install Inno Setup 7 from its [official downloads page](https://jrsoftware.org/inno-setup/downloads). The x64 compiler is recommended by Inno, but either compiler edition can build this project's x64 installer. If you use WinGet, the version-7 package is:

```powershell
winget install --id JRSoftware.InnoSetup.7 -e -s winget -i
```

Open PowerShell in the Uninstallr folder containing `package.json`, then run:

```powershell
.\build-installer.cmd --local-only
```

Local-only mode runs the full dependency, test, Python/Electron packaging, and installer build pipeline without GitHub operations. Node.js 22.12+ x64, CPython 3.11–3.14 x64, and Git for Windows are also required; Git is used by the build verification tests. For an existing prepared environment, add `--skip-dependencies` to avoid reinstalling dependencies; the builder still tests and rebuilds.

Running `build-installer.cmd` without `--local-only`, including double-clicking it, also creates the public `resrge/Uninstallr` repository if needed, pushes the source, and publishes a release after a successful build. Use local-only mode while checking compiler setup or testing an installer. See [GITHUB.md](GITHUB.md) for the automatic publication workflow and retry options.

The output names remain:

```text
dist\installer\Uninstallr-<version>-Setup-x64.exe
dist\installer\Uninstallr-<version>-Setup-x64.exe.sha256
dist\installer\latest.json
```

Use the generated files together when publishing a GitHub Release. If the previous package version has already been published, choose a higher version before rebuilding; [GITHUB.md](GITHUB.md) gives the commands.

## Compiler detection

The builder checks all `ISCC.exe` matches on PATH, native and x86 Program Files folders, the current user's Programs folder, and current-user/local-machine installation records in both registry views. It includes the two official Inno 7 installation identities:

- `Inno Setup 7`
- `Inno Setup 7 (32-bit)`

This covers the x86 edition's per-user folder suffix and registry key. An earlier Inno 6 entry on PATH does not prevent discovery of a supported Inno 7 installation. The builder prints the selected compiler version and path.

If the executable has missing or zero-valued file-version metadata, the builder queries the compiler in a bounded subprocess. Inno 7.1+ can report its exact engine version. For Inno 7.0, the known legacy response identifies the major version and is displayed as `7.x (exact version unavailable)`; it is not presented as a measured patch version. Failed or unrecognized responses are rejected.

For a custom installation, select the compiler explicitly for the current PowerShell session:

```powershell
$env:UNINSTALLR_ISCC = "C:\Program Files\Inno Setup 7\ISCC.exe"
.\build-installer.cmd --local-only
```

Set that value to the real absolute path on your computer. An x86 per-user example is:

```powershell
$env:UNINSTALLR_ISCC = "$env:LOCALAPPDATA\Programs\Inno Setup 7 (32-bit)\ISCC.exe"
.\build-installer.cmd --local-only
```

## Compatibility changes

The previous 6.3 minimum was incorrect because the script already used a handle type introduced in Inno 7. The revised minimum matches the script's actual requirements.

`SetupArchitecture=x64` controls the architecture of Setup itself. `ArchitecturesInstallIn64BitMode` controls installation behavior, and choosing an x64 compiler does not automatically choose an x64 Setup executable. The revised script specifies both explicitly.

The updater's Windows API declarations use pointer-sized `HANDLE` values, fixed-width `DWORD` and `BOOL` values, and the Unicode process-path API. PID parsing accepts canonical nonzero decimal values within the Windows DWORD range. The stable application ID, per-user installation directory, GitHub asset names, and update switches remain compatible with existing project builds.

The build invocation retains `/D` compiler defines, which work in Inno 7.0. It does not require the long option aliases introduced in 7.1; the version-detection fallback explicitly handles 7.0's lack of a `--version` option.

## Validation limits

This revision was checked against official Inno 7 documentation and stable source definitions. Actual ISCC compilation, PowerShell execution, installation, upgrade, and relaunch still require a Windows test machine; those operations were not run on the Linux development host. Follow [WINDOWS-VALIDATION.md](WINDOWS-VALIDATION.md).

## References

- [Inno Setup 7 revision history](https://jrsoftware.org/files/is7-whatsnew.htm)
- [64-bit Inno Setup](https://jrsoftware.org/inno-setup/documentation/topic_64bit.htm)
- [SetupArchitecture](https://jrsoftware.org/inno-setup/documentation/topic_setup_setuparchitecture.htm)
- [DLL calls and Windows API types](https://jrsoftware.org/inno-setup/documentation/topic_scriptdll.htm)
- [Official Inno 7.1.1 installer source](https://github.com/jrsoftware/issrc/blob/is-7_1_1/setup.iss)
- [Compiler command-line options](https://jrsoftware.org/inno-setup/documentation/topic_compilercmdline.htm)
