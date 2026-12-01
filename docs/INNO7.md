# Build with Inno Setup 7

Uninstallr 0.1.0-alpha.3 requires **Inno Setup 7.0 or newer** and generates a native x64 Setup executable containing Electron and the compiled Rust helper. The application target remains native Windows 11 x64. The stable application identity, asset naming pattern, and in-app update switches are unchanged.

Alpha.3's new UAC request applies only when a reviewed vendor uninstaller requires administrator permission. Uninstallr Setup and in-app updates remain per-user with `PrivilegesRequired=lowest`; installing or updating Uninstallr does not require an administrator prompt. Electron and the helper also continue running in the signed-in user's context. The vendor consent path has its own native Windows checks in [WINDOWS-VALIDATION.md](WINDOWS-VALIDATION.md).

## Build

Install Inno Setup 7 from its [official downloads page](https://jrsoftware.org/inno-setup/downloads). The x64 compiler is recommended by Inno, but either compiler edition can build this project's x64 installer. If you use WinGet, the version-7 package is:

```powershell
winget install --id JRSoftware.InnoSetup.7 -e -s winget -i
```

The Windows build also needs:

- Node.js 22.12+ x64 and npm.
- Rust **1.100.1** for **`x86_64-pc-windows-msvc`**, installed through [rustup](https://rust-lang.org/install).
- Visual Studio Build Tools with **Desktop development with C++**, MSVC x64/x86 tools, and a Windows SDK. See [Rust's MSVC setup guide](https://rust-lang.github.io/rustup/installation/windows-msvc.html).
- Git for Windows, which is used by the build verification tests.

Python and PyInstaller are no longer build dependencies. The builder validates the pinned Rust host/version and links an MSVC/SDK probe before installing JavaScript dependencies. After installing Rust and the native tools, reopen PowerShell in the Uninstallr folder containing `package.json` and run:

```powershell
rustup toolchain install 1.100.1-x86_64-pc-windows-msvc --profile minimal
.\build-installer.cmd --local-only
```

Local-only mode runs the dependency checks, Rust and Node tests, native helper build, Electron packaging, and installer compilation without GitHub operations. For an existing prepared environment, add `--skip-dependencies` to skip `npm ci`; tests and helper/package builds still run. Cargo always uses `helper/Cargo.lock` with `--locked`, reuses its cache, and may download any missing locked crates. This option is not an offline-build switch.

Running `build-installer.cmd` without `--local-only`, including double-clicking it, also creates the public `resrge/Uninstallr` repository if needed, pushes the source, and publishes a release after a successful build. Use local-only mode while checking compiler setup or testing an installer. See [GITHUB.md](GITHUB.md) for the automatic publication workflow and retry options.

The output names remain:

```text
dist\installer\Uninstallr-<version>-Setup-x64.exe
dist\installer\Uninstallr-<version>-Setup-x64.exe.sha256
dist\installer\latest.json
```

Use the generated files together when publishing a GitHub Release. If the previous package version has already been published, choose a higher version before rebuilding; [GITHUB.md](GITHUB.md) gives the commands.

## Rust packaging and source migration

The root `package.json` controls the release version. The npm `version` hook and build entry points synchronize the package entry in `helper/Cargo.toml` and the helper's own entry in `helper/Cargo.lock`. Cargo's build script validates this equality and embeds the canonical version. The helper's `--version` output must match before the build can stage or package it.

The Windows release target is `x86_64-pc-windows-msvc`, built with Rust 1.100.1 and `target-feature=+crt-static`. The helper links the MSVC CRT statically and does not need a separately installed Python, Rust, or VC runtime. Its build output is staged under `build/resources/helper` as `uninstallr-helper.exe`, `build-info.json`, and `THIRD-PARTY-NOTICES.txt`. The build record ties the executable hash and release version to its source inputs. The packager checks this record before copying `resources/helper` outside `app.asar`.

If this source is extracted over an older checkout, the build first runs `scripts/migrate-helper-source.cjs`. It preserves only the fixed list of obsolete Python helper sources, tests, and build scripts in `build/legacy-python-backup/migration-*`; local edits stay in the backup. It leaves the Python installation and any old `.venv` alone. This migration and Cargo-version synchronization finish **before** publisher `prepare` records the source fingerprint. A `--publish-only` retry intentionally changes none of those inputs.

Keep `package-lock.json`, `helper/Cargo.lock`, `rust-toolchain.toml`, and `.cargo/config.toml` with the complete source. A missing lockfile or an incompatible compiler stops the build rather than selecting unlocked dependencies or a different helper implementation.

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

## Installer and upgrade compatibility

`SetupArchitecture=x64` controls the architecture of Setup itself. `ArchitecturesInstallIn64BitMode` controls installation behavior, and choosing an x64 compiler does not automatically choose an x64 Setup executable. The script specifies both explicitly. Inno 7 provides the pointer-sized `HANDLE` type used by the update coordination code.

The updater's Windows API declarations use pointer-sized `HANDLE` values, fixed-width `DWORD` and `BOOL` values, and the Unicode process-path API. PID parsing accepts canonical nonzero decimal values within the Windows DWORD range. The stable application ID, per-user installation directory, GitHub asset names, and update switches remain compatible with existing project builds.

The build invocation retains `/D` compiler defines, which work in Inno 7.0. It does not require the long option aliases introduced in 7.1; the version-detection fallback explicitly handles 7.0's lack of a `--version` option.

Both the installed helper and the new Rust helper use `Local\Uninstallr.DesktopRunning`. Manual installation/uninstallation requires the app to be closed; an in-app update captures the original application process and waits up to sixty seconds for it and all helper-marker handles to close. It never force-kills an uninstaller.

Only after installation succeeds, `CurStepChanged(ssDone)` attempts to remove the exact `{app}\resources\helper\_internal` directory, the former bundled Python runtime. Failed, cancelled, or rolled-back installs keep it. The targeted `DelTree` call does not traverse reparse-point targets, and cleanup failure is logged without changing an otherwise successful install result. The Rust package has no `_internal` directory. The installer does not recursively erase the application folder or settings/history. The new executable keeps the same name and JSONL interface, allowing the earlier installed updater to use the same handoff. Test successful and failed upgrades, including a custom install directory and retained local data, before distributing the Rust release.

## Validation limits

Linux Rust tests and MSVC-target source checks do not execute the native Windows helper or an Inno installer. For this Rust revision, run the PowerShell builder and ISCC on Windows, then observe fresh installation, direct helper launch, registry/Appx behavior, upgrade from the previous package, legacy runtime cleanup, update relaunch, and removal. Follow [WINDOWS-VALIDATION.md](WINDOWS-VALIDATION.md); record actual results separately from this build guide.

## References

- [Inno Setup 7 revision history](https://jrsoftware.org/files/is7-whatsnew.htm)
- [64-bit Inno Setup](https://jrsoftware.org/inno-setup/documentation/topic_64bit.htm)
- [SetupArchitecture](https://jrsoftware.org/inno-setup/documentation/topic_setup_setuparchitecture.htm)
- [DLL calls and Windows API types](https://jrsoftware.org/inno-setup/documentation/topic_scriptdll.htm)
- [Official Inno 7.1.1 installer source](https://github.com/jrsoftware/issrc/blob/is-7_1_1/setup.iss)
- [Compiler command-line options](https://jrsoftware.org/inno-setup/documentation/topic_compilercmdline.htm)
- [Setup event timing, including successful-install `ssDone`](https://jrsoftware.org/inno-setup/documentation/topic_scriptevents.htm)
- [DelTree and reparse-point handling](https://jrsoftware.org/inno-setup/documentation/topic_isxfunc_deltree.htm)
