# Uninstallr

**0.1.0-alpha.5 · Windows desktop source project · Rust helper**

A dedicated Windows application manager built with **Electron + Node.js + Rust**. The alpha.2 release ported the native helper from Python to Rust, including Windows inventory, reviewed uninstall plans, execution, verification, and conservative leftover inspection. This alpha.3 revision adds Windows UAC consent for reviewed vendor uninstallers that require administrator permission. The Electron interface, Inno Setup 7 installer, and GitHub release updater keep their existing contracts. This source revision needs the Windows checks described in [WINDOWS-VALIDATION.md](docs/WINDOWS-VALIDATION.md).

## Alpha.5 updater handoff fix

Alpha.4 can download updates but was observed closing without starting the upgrade. It considered Node's `spawn` event sufficient to exit the application, even though Inno Setup could fail to initialize silently. Alpha.5 adds an `/UPDATEACK` handshake generated after Inno verifies the updater process, and waits for that acknowledgement before calling `app.quit()`. Launch errors, early Setup exit, and missing acknowledgement leave the app open with an error and the log location. **Install alpha.5 manually once from the generated Setup EXE or the GitHub release**, because alpha.4's broken updater cannot reliably apply the fix to itself. The upgraded install then uses the new handoff for later updates.

## Start here

For an existing checkout, copy this revision's source into the same project folder and **keep its `.git` directory**. The build moves only the obsolete Python helper sources, tests, and build scripts into `build/legacy-python-backup/migration-*` before recording the source for publication. Those backups preserve local edits and are excluded from Git and packaging. It does not remove a Python installation or your old `.venv`.

This revision is already versioned **0.1.0-alpha.5**, following the published alpha.4. Do not publish another installer under the alpha.4 tag. A prior completed build's `--publish-only` receipt belongs to its original source; finish any pending publication before replacing that source.

Extract the source ZIP into a normal development folder, such as `C:\Projects\Uninstallr`. Keep the complete directory together.

Development prerequisites:

- Native Windows 11 x64 is the target for live operations and the installer.
- Node.js **22.12 or newer**, with npm; use the x64 Windows build for packaging.
- [Rust via rustup](https://rust-lang.org/install), with the pinned **1.100.1 x86_64-pc-windows-msvc** toolchain. Cargo comes with Rust.
- Visual Studio's **Desktop development with C++** workload, including MSVC x64/x86 build tools and a Windows SDK. See [Rust's MSVC setup guide](https://rust-lang.github.io/rustup/installation/windows-msvc.html). Python and PyInstaller are no longer required.
- [Inno Setup **7.0 or newer**](https://jrsoftware.org/isdl.php) to build the installer.
- [Git for Windows](https://git-scm.com/downloads/win) for the build's Git integration tests and source publication.
- [GitHub CLI](https://cli.github.com/), signed in as **resrge**, for automatic source and release publication. Local-only builds do not need a GitHub login or GitHub CLI.
- WinGet is optional; desktop and Store discovery do not require it.

After installing Rust and the MSVC tools, reopen the terminal in the project directory. Install the pinned toolchain once, then start the demo:

```powershell
rustup toolchain install 1.100.1-x86_64-pc-windows-msvc --profile minimal
npm.cmd ci
npm.cmd run doctor
npm.cmd run demo
```

The demo uses sample applications and simulated uninstalls. Close it before opening the live application:

```powershell
npm.cmd start
```

On Windows, `npm.cmd start` reads the signed-in user's desktop and Store application inventory. Starting or refreshing the app does not uninstall software. Select applications, review the commands, and approve the native confirmation dialog to start a removal.

On Linux or macOS, the Electron application uses clearly labelled demo mode. This is a Windows utility; those platforms are not live uninstall targets.

The Windows commands use `npm.cmd` so PowerShell does not need permission to run `npm.ps1`. No machine-wide execution policy change is needed. On Linux or macOS, use `npm` for the demo commands.

### Rust development builds

`npm.cmd start` and `npm.cmd run demo` compile the Rust helper automatically before opening Electron. On Windows the development executable is `helper/target/x86_64-pc-windows-msvc/debug/uninstallr-helper.exe`; on Linux or macOS it is `helper/target/debug/uninstallr-helper`. The app verifies that the helper reports the same version as `package.json`.

For a deliberate development override only, `UNINSTALLR_HELPER` accepts one absolute path to a compiled helper executable:

```powershell
$env:UNINSTALLR_HELPER = 'C:\Path\To\uninstallr-helper.exe'
npm.cmd start
```

Packaged builds always use their bundled helper and ignore this override. No helper HTTP server, Python runtime, or separately installed Rust runtime is used. For Linux or macOS demo development, install the pinned `1.100.1` toolchain for your host with rustup and use `npm` in place of `npm.cmd`.

## What is in this build

| Area | Implemented behavior |
| --- | --- |
| Installed apps | Search, source and scope filters, sort, installer-reported size, application detail panel, and selection of up to 50 apps |
| Desktop inventory | HKCU and HKLM uninstall entries, with 32-bit and 64-bit registry views |
| Store inventory | Current-user Appx/MSIX packages, including bundles; protected Windows infrastructure is excluded from removal |
| Optional WinGet view | Documented JSON export, exact package IDs, and an explicit alternate-source view |
| Uninstall review | Helper-generated commands, scope and permission notes, quiet-mode selection, and a final native confirmation |
| Queue | One operation at a time, stop after current, per-result reporting, and a stop on cancellation, failure, restart requirement, or uncertain completion |
| Activity | Separate live/demo histories, retained locally, with up to 500 attempts |
| Leftovers | Read-only review of eligible registered desktop install directories after confirmed removals in the current session |
| Reports | Explicit JSON export of inventory, activity, or leftover results through a save dialog |
| Demo | Sample data and simulated removal without reading or changing installed software |
| Packaging | Windows scripts to compile a native Rust x64 helper and bundle it with Electron into a portable directory and ZIP |
| Installer | Per-user Inno Setup EXE, Start Menu entry, optional desktop shortcut, and Windows uninstall entry |
| Updates | Configured public GitHub release checks, automatic verified downloads, and an explicit **Restart to update** action |

### Discovery and removal are separate

Seeing an entry does not guarantee that this alpha can uninstall it. Unsupported or protected entries remain visible with an explanation. The helper blocks ambiguous executable paths, shell/script wrappers, missing uninstallers, shared runtimes, and known Windows infrastructure. It does not guess an executable or fall back to a command shell.

Uninstallr also blocks its own uninstall entry. To remove Uninstallr, close it and use **Windows Settings → Apps → Installed apps**. This keeps its running helper and uninstall queue from blocking its own installer.

MSI removal uses the exact product-code GUID and suppresses automatic restarts; Windows Installer manages its own permission prompts. Other vendor uninstallers control their own dialogs and restart behavior.

### Administrator permission for a vendor uninstaller

After you review and confirm a vendor EXE removal, the helper first tries to start that exact executable normally. If Windows refuses that launch with error `740` (elevation required), alpha.3 makes one UAC request for the reviewed executable and its original argument tail. Windows asks for administrator consent or credentials, as appropriate for your account. Approving the prompt starts the vendor uninstaller, and Uninstallr waits for its result before checking whether the application was removed. See Microsoft's [application launch documentation](https://learn.microsoft.com/en-us/windows/win32/shell/launch).

Declining or dismissing that UAC request records **Cancelled** in Activity with an explanation and stops the remaining queue. The review is consumed; trying again requires a new review and confirmation. If Windows starts the uninstaller without returning an observable process, or its result cannot be read, Uninstallr reports an uncertain failure and stops. It does not retry automatically or claim the application was removed.

This replaces alpha.2's `ELEVATION_REQUIRED` result for supported vendor uninstallers such as the reported Canon utility. Uninstallr and its helper continue running as your normal user; you do not need to restart the whole application as administrator. Store removal and the optional WinGet path retain their existing behavior and current-user context. Native Windows consent, credential, and cancellation checks remain required before calling this a tested Windows release.

### WinGet is an alternate inventory

WinGet can recognize an application that was installed by another method. Its entries can overlap the desktop inventory, so native and WinGet records cannot be mixed in one batch. WinGet is off by default and can be enabled in Settings. It may contact its configured source. Uninstallr does not accept source terms on the user's behalf; if needed, run `winget list` in a terminal and review those terms there.

WinGet export omission cannot establish that an application was physically removed. Successful live WinGet operations therefore report **Removal unverified**, and the queue pauses after that result. Refresh and inspect Windows Installed apps before reviewing another operation.

### Leftovers are read-only

The report examines only a known desktop install location after a confirmed removal in this session. The interface retains the 50 most recent removals for inspection. It refreshes ownership information, skips shared/root/system locations and reparse points, and does not walk through the folder's contents. AppData folders and registry keys are not guessed by product-name matching. No file or registry cleanup operation is implemented.

A candidate directory may still contain personal data. The report is evidence for inspection, not a claim that every file is disposable or that all application traces have been found.

## How the stack fits together

| Layer | Responsibility |
| --- | --- |
| Electron renderer | Local HTML/CSS/JavaScript interface, inventory display, selection, review, and progress |
| Node.js in Electron main | Validated IPC, Rust process lifecycle, confirmation, queue, local state, native save dialogs, and GitHub updates |
| Rust helper | Windows discovery, stable identities, command validation, plan revalidation, execution, and post-operation checks |

Electron already includes Node.js for the running desktop app. Rust communicates through private stdin/stdout JSON lines; there is no localhost web server or open listening port. The renderer has context isolation and sandboxing enabled, and Node integration disabled. It receives a small operation-specific bridge rather than unrestricted filesystem or shell access. The Rust helper uses Windows APIs for registry access and its lifetime marker, and invokes the existing fixed Windows PowerShell/Appx and WinGet entry points where appropriate.

Plans expire after ten minutes and each app can be attempted only once per plan. A refresh invalidates previous reviews. If a long-running uninstaller passes the expiry time, it can finish, but remaining applications require a new review. Closing the window during a running batch does not interrupt the current installer.

## Build and publish the Windows installer

The launcher and update configuration already target **`resrge/Uninstallr`**. On Windows x64, install the prerequisites above, then run:

```powershell
Set-Location "C:\Projects\Uninstallr"
.\build-installer.cmd
```

You can also double-click `build-installer.cmd`. The normal run builds the installer, creates a **public** GitHub repository if needed, commits and pushes the source, and publishes the installer to GitHub Releases. Both the source and installer downloads will be public. It reuses the existing GitHub CLI login for `resrge`; a separate login is unnecessary when that account is already active.

The installer script explicitly generates an x64 Setup executable with Inno Setup 7. Both the x64 and x86 editions of its compiler can produce this installer. See [INNO7.md](docs/INNO7.md) for detection paths and manual compiler selection.

The launcher starts `scripts/build-and-publish.ps1`, which checks the GitHub destination and account, preserves obsolete Python sources, and synchronizes the Cargo package version before recording the source state. The build checks the pinned Rust toolchain and compiles a small probe to verify the MSVC linker and Windows SDK. It installs npm dependencies, fetches the locked Rust dependencies, runs the tests, compiles the Rust release helper, packages Electron, and compiles `installer/Uninstallr.iss`. It then writes the installer checksum and update manifest. The PowerShell execution-policy override applies only to those builder processes.

Publication starts only after a successful build. The publisher verifies the three generated files, commits source while respecting `.gitignore`, pushes the current branch and matching version tag, uploads the release files to a draft, verifies the upload, and publishes it. The current alpha is marked as a prerelease. Existing history, unrelated remotes, and published versions are not replaced.

The three release files are:

```text
dist/installer/Uninstallr-0.1.0-alpha.3-Setup-x64.exe
dist/installer/Uninstallr-0.1.0-alpha.3-Setup-x64.exe.sha256
dist/installer/latest.json
```

For a terminal run without the final pause, use `npm.cmd run build:installer` or `.\build-installer.cmd --no-pause`. These commands also publish by default. After dependencies are installed, `--skip-dependencies` skips the explicit npm-install and Cargo-fetch stages while still running tests, rebuilding, and publishing. Cargo always uses `--locked`; it may still fetch a missing locked dependency during compilation. Set `UNINSTALLR_ISCC` to the full path of `ISCC.exe` if Inno Setup is installed in a custom location.

To build for local testing without any GitHub operations:

```powershell
.\build-installer.cmd --local-only --skip-dependencies
```

If a default build completes but a subsequent push or upload fails, retry publication with `.\build-installer.cmd --publish-only`. It requires that completed build's saved receipt and unchanged source and release files. Local-only builds do not create a publication receipt. See [GITHUB.md](docs/GITHUB.md) for retry behavior, account troubleshooting, and version bumps.

The builder also produces `dist/Uninstallr-win32-x64/` and `dist/Uninstallr-0.1.0-alpha.5-windows-x64.zip`. To build only those portable outputs, install the Rust/MSVC prerequisites, run `npm.cmd ci`, then `npm.cmd run build:win`. Keep the complete portable directory together, including `resources/helper/uninstallr-helper.exe`, its third-party notices, and `resources/update-config.json`. The Windows helper links the Microsoft C runtime statically. Recipients do not need Python, Rust, Cargo, or a separate Node.js installation.

The installer targets native Windows 11 x64, defaults to `%LOCALAPPDATA%\Programs\Uninstallr`, and installs for the signed-in user without requesting administrator privileges. It creates a Start Menu entry and Windows uninstall entry; the desktop shortcut and launch-after-install options are unchecked initially. Upgrades retain the installation directory and remove the obsolete, app-owned `resources/helper/_internal` Python runtime only after successful installation. The old app and helper must finish first; a failed or cancelled installation keeps the old runtime available. Removing the app preserves settings, history, exports, and unrelated files.

The build is unsigned: no signing certificate or Authenticode signing step is supplied. This delivery contains the source and builder; the EXE is built on your Windows machine. Use `--local-only` to test installation and the application before running the automatic publication workflow. The installer does not add a service, startup task, or firewall rule.

### Compatibility with the working release

The stable installer AppId, install directory, helper filename, JSONL methods, application IDs, local state, release filenames, and update handoff are retained. The previous Packager author fix and GitHub remote-tag verification fix are included. [GITHUB.md](docs/GITHUB.md) retains the historical draft-recovery instructions for older builds.

## GitHub source and automatic updates

The normal builder publishes source and releases to **`resrge/Uninstallr`**. Follow [GITHUB.md](docs/GITHUB.md) for the workflow and recovery commands. For the next update, change the package version, then run the builder again:

```powershell
npm.cmd version 0.1.0-alpha.6 --no-git-tag-version
.\build-installer.cmd
```

The npm version hook synchronizes `helper/Cargo.toml` and the helper's entry in `helper/Cargo.lock` with `package.json` and `package-lock.json`. Dependency versions are preserved. The Rust build rejects a version mismatch, and the builder creates the matching commit and release tag. The optional `configure:updates` command only saves the update repository in the project; it does not publish anything. No configuration command is needed for the supplied `resrge/Uninstallr` target.

In a configured, packaged Windows app, automatic checking is enabled by default. The first check is attempted about **10 seconds after startup**, then every **6 hours while the app is open**; scheduled checks are skipped while an operation or confirmation is active. A newer eligible release downloads automatically. Its expected filename, size, and SHA-256 are checked before the app offers **Restart to update**, and the cached file is checked again before launch. The expected SHA-256 must come from GitHub's asset digest or the release's matching `latest.json`; if both are present they must agree.

You choose when to restart. Update installation is blocked during a scan, confirmation, or uninstall queue. Alpha.5 waits for an explicit Inno Setup initialization acknowledgement before closing Electron. If Setup exits early or does not acknowledge startup, Uninstallr stays open and reports the path to its `updates/install.log` diagnostic. The installer then waits for the original app process and helper to exit normally; it does not force-close a running vendor uninstaller. Source runs, demo mode, and browser previews do not check GitHub. Settings provides a manual check and a switch for automatic checking. With the default `auto` channel, alpha builds use preview releases; stable builds use stable releases.

The portable packaged build can also check for updates. **Restart to update** applies the per-user Inno installer in its current application directory and creates the Windows uninstall entry there.

Builds without a configured repository remain usable with updates unavailable. The packager can infer a valid GitHub `origin` when both configured repository fields are empty, but explicitly configuring it makes the release source clear. The updater needs public releases and does not embed a GitHub token.

## Check the project

```powershell
npm.cmd test
npm.cmd run doctor
```

`npm.cmd test` runs Cargo's Rust tests, builds the actual development helper, and runs the Node suite against it. Tests cover command/identity boundaries, stale and single-use plans, protected entries, queue behavior, local state failures, helper lifetime coordination, update validation and download failures, packaging metadata, source migration, version synchronization, publication guards, and a real Node-to-Rust demo round trip. They do not uninstall actual applications, publish to a live GitHub account, or perform a Windows installer lifecycle.

See `docs/VALIDATION.md` for this build's recorded results and `docs/WINDOWS-VALIDATION.md` for the outstanding Windows checks.

## Source layout

| Directory | Contents |
| --- | --- |
| `src/main` | Electron entry point, preload bridge, helper client, queue, update service, validation, and local state |
| `src/renderer` | Plain HTML/CSS/JavaScript interface and explicitly labelled browser sample preview |
| `helper/src` | Rust entry point, Windows providers, reviewed-plan engine, lifetime guard, and demo backend |
| `helper/tests` | Rust engine, protocol/process, and version integration tests |
| `helper/Cargo.toml`, `helper/Cargo.lock` | Rust package definition and exact dependency resolution |
| `tests` | Node behavior, publishing, build, migration, and native-helper bridge tests |
| `scripts` | Rust environment checks/builds, portable and installer builds, GitHub publication, and update repository configuration |
| `installer` | Inno Setup script and application-exit coordination |
| `assets` | Application icon source and Windows icon |
| `docs` | GitHub publishing commands, architecture, protocol, and validation records/checklist |

Open `src/renderer/index.html` directly in a browser to inspect the sample interface without starting Electron. The browser preview cannot scan or uninstall applications. Local Electron/Rust development is the route for testing the integrated application.

## Local state

The app stores its settings and history under Electron's normal per-user application-data directory, in separate `live` and `demo` subdirectories. Downloaded installers and the update installation log live in its `updates` subdirectory. GitHub update requests fetch release metadata and assets; they do not upload inventory, history, or reports. There is no telemetry. JSON exports occur only through the explicit Export action. Reported sizes are installer estimates; the UI does not claim measured reclaimed space.

## Reference documentation

- [Electron security](https://www.electronjs.org/docs/latest/tutorial/security)
- [Electron context isolation](https://www.electronjs.org/docs/latest/tutorial/context-isolation)
- [Electron 45.5.0 release](https://releases.electronjs.org/release/v45.5.0)
- [Windows uninstall registry properties](https://learn.microsoft.com/en-us/windows/win32/msi/uninstall-registry-key)
- [Microsoft Installer command options](https://learn.microsoft.com/en-us/windows/win32/msi/standard-installer-command-line-options)
- [Get-AppxPackage](https://learn.microsoft.com/en-us/powershell/module/appx/get-appxpackage?view=windows-11)
- [Remove-AppxPackage](https://learn.microsoft.com/en-us/powershell/module/appx/remove-appxpackage?view=windows-11)
- [WinGet export](https://learn.microsoft.com/en-us/windows/package-manager/winget/export)
- [WinGet uninstall](https://learn.microsoft.com/en-us/windows/package-manager/winget/uninstall)
- [Inno Setup documentation](https://jrsoftware.org/ishelp/)
- [GitHub Releases API](https://docs.github.com/en/rest/releases/releases)

Prepared November 30, 2026.

See [Alpha 4 features and limits](docs/ALPHA4.md) for grouping, explanations, and persistent Always keep preferences.
