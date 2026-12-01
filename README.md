# Uninstallr

**0.1.0-alpha.1 · Windows desktop source project**

A dedicated Windows application manager built with **Electron + Node.js + Python**. This source project includes a local inventory, a reviewable uninstall queue, conservative leftover inspection, an Inno Setup installer builder, and GitHub release updates. It is an early development build; the Windows install, update, and uninstall lifecycle still needs the validation described in [WINDOWS-VALIDATION.md](docs/WINDOWS-VALIDATION.md).

## Start here

Extract the source ZIP into a normal development folder, such as `C:\Projects\Uninstallr`. Keep the complete directory together.

Development prerequisites:

- Native Windows 11 x64 is the target for live operations and the installer.
- Node.js **22.12 or newer**, with npm; use the x64 Windows build for packaging.
- Python **3.11 or newer** for development; Windows packaging requires **CPython 3.11–3.14 x64**.
- [Inno Setup **7.0 or newer**](https://jrsoftware.org/isdl.php) to build the installer.
- [Git for Windows](https://git-scm.com/downloads/win) for the build's Git integration tests and source publication.
- [GitHub CLI](https://cli.github.com/), signed in as **resrge**, for automatic source and release publication. Local-only builds do not need a GitHub login or GitHub CLI.
- WinGet is optional; desktop and Store discovery do not require it.

Open a terminal in the project directory:

```powershell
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

### Python selection

The desktop application uses an explicit `UNINSTALLR_PYTHON` path when supplied, then the project `.venv`, then `py -3` / `python` on Windows. An override is a path to one executable, not a command with flags:

```powershell
$env:UNINSTALLR_PYTHON = 'C:\Path\To\Python\python.exe'
npm.cmd start
```

The Python helper uses only the standard library during development. You do not need Flask, FastAPI, a database server, or a Python package installation to run it from source.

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
| Packaging | Windows scripts to bundle Python and Electron into a portable x64 directory and ZIP |
| Installer | Per-user Inno Setup EXE, Start Menu entry, optional desktop shortcut, and Windows uninstall entry |
| Updates | Configured public GitHub release checks, automatic verified downloads, and an explicit **Restart to update** action |

### Discovery and removal are separate

Seeing an entry does not guarantee that this alpha can uninstall it. Unsupported or protected entries remain visible with an explanation. The helper blocks ambiguous executable paths, shell/script wrappers, missing uninstallers, shared runtimes, and known Windows infrastructure. It does not guess an executable or fall back to a command shell.

Uninstallr also blocks its own uninstall entry. To remove Uninstallr, close it and use **Windows Settings → Apps → Installed apps**. This keeps its running helper and uninstall queue from blocking its own installer.

MSI removal uses the exact product-code GUID and suppresses automatic restarts. Other vendor uninstallers control their own prompts and restart behavior. A vendor EXE that needs elevation before launch can return Windows error 740; this alpha reports the limitation and does not relaunch the whole application as administrator.

### WinGet is an alternate inventory

WinGet can recognize an application that was installed by another method. Its entries can overlap the desktop inventory, so native and WinGet records cannot be mixed in one batch. WinGet is off by default and can be enabled in Settings. It may contact its configured source. Uninstallr does not accept source terms on the user's behalf; if needed, run `winget list` in a terminal and review those terms there.

WinGet export omission cannot establish that an application was physically removed. Successful live WinGet operations therefore report **Removal unverified**, and the queue pauses after that result. Refresh and inspect Windows Installed apps before reviewing another operation.

### Leftovers are read-only in alpha 1

The report examines only a known desktop install location after a confirmed removal in this session. The interface retains the 50 most recent removals for inspection. It refreshes ownership information, skips shared/root/system locations and reparse points, and does not walk through the folder's contents. AppData folders and registry keys are not guessed by product-name matching. No file or registry cleanup operation is implemented.

A candidate directory may still contain personal data. The report is evidence for inspection, not a claim that every file is disposable or that all application traces have been found.

## How the stack fits together

| Layer | Responsibility |
| --- | --- |
| Electron renderer | Local HTML/CSS/JavaScript interface, inventory display, selection, review, and progress |
| Node.js in Electron main | Validated IPC, Python process lifecycle, confirmation, queue, local state, native save dialogs, and GitHub updates |
| Python helper | Windows discovery, stable identities, command validation, plan revalidation, execution, and post-operation checks |

Electron already includes Node.js for the running desktop app. Python communicates through private stdin/stdout JSON lines; there is no localhost web server or open listening port. The renderer has context isolation and sandboxing enabled, and Node integration disabled. It receives a small operation-specific bridge rather than unrestricted filesystem or shell access.

Plans expire after ten minutes and each app can be attempted only once per plan. A refresh invalidates previous reviews. If a long-running uninstaller passes the expiry time, it can finish, but remaining applications require a new review. Closing the window during a running batch does not interrupt the current installer.

## Build and publish the Windows installer

The launcher and update configuration already target **`resrge/Uninstallr`**. On Windows x64, install the prerequisites above, then run:

```powershell
Set-Location "C:\Projects\Uninstallr"
.\build-installer.cmd
```

You can also double-click `build-installer.cmd`. The normal run builds the installer, creates a **public** GitHub repository if needed, commits and pushes the source, and publishes the installer to GitHub Releases. Both the source and installer downloads will be public. It reuses the existing GitHub CLI login for `resrge`; a separate login is unnecessary when that account is already active.

The installer script explicitly generates an x64 Setup executable with Inno Setup 7. Both the x64 and x86 editions of its compiler can produce this installer. See [INNO7.md](docs/INNO7.md) for detection paths and manual compiler selection.

The launcher starts `scripts/build-and-publish.ps1`, which checks the GitHub destination and account, then runs the existing build-only script in a child PowerShell process. The build checks the installed tools, creates or reuses the project `.venv`, installs the pinned Python and npm dependencies, runs the tests, rebuilds the helper, packages Electron, and compiles `installer/Uninstallr.iss`. It then writes the installer checksum and update manifest. The PowerShell execution-policy override applies only to those builder processes.

Publication starts only after a successful build. The publisher verifies the three generated files, commits source while respecting `.gitignore`, pushes the current branch and matching version tag, uploads the release files to a draft, verifies the upload, and publishes it. The current alpha is marked as a prerelease. Existing history, unrelated remotes, and published versions are not replaced.

The three release files are:

```text
dist/installer/Uninstallr-0.1.0-alpha.1-Setup-x64.exe
dist/installer/Uninstallr-0.1.0-alpha.1-Setup-x64.exe.sha256
dist/installer/latest.json
```

For a terminal run without the final pause, use `npm.cmd run build:installer` or `.\build-installer.cmd --no-pause`. These commands also publish by default. After dependencies are installed, `--skip-dependencies` reuses them while still running tests, rebuilding, and publishing. Set `UNINSTALLR_ISCC` to the full path of `ISCC.exe` if Inno Setup is installed in a custom location. `UNINSTALLR_PYTHON` selects the base Python interpreter when the project environment is first created.

To build for local testing without any GitHub operations:

```powershell
.\build-installer.cmd --local-only --skip-dependencies
```

If a default build completes but a subsequent push or upload fails, retry publication with `.\build-installer.cmd --publish-only`. It requires that completed build's saved receipt and unchanged source and release files. Local-only builds do not create a publication receipt. See [GITHUB.md](docs/GITHUB.md) for retry behavior, account troubleshooting, and version bumps.

The builder also produces `dist/Uninstallr-win32-x64/` and `dist/Uninstallr-0.1.0-alpha.1-windows-x64.zip`. To build only those portable outputs, prepare `.venv` with `requirements-build.txt`, run `npm.cmd ci`, then `npm.cmd run build:win`. Keep the complete portable directory together, including `resources/helper/_internal` and `resources/update-config.json`. Recipients do not need separate Python or Node installations.

The installer targets native Windows 11 x64, defaults to `%LOCALAPPDATA%\Programs\Uninstallr`, and installs for the signed-in user without requesting administrator privileges. It creates a Start Menu entry and Windows uninstall entry; the desktop shortcut and launch-after-install options are unchecked initially. Upgrades retain the installation directory. Removing the app preserves settings, history, exports, and unrelated files.

The build is unsigned: no signing certificate or Authenticode signing step is supplied. This delivery contains the source and builder; the EXE is built on your Windows machine. Use `--local-only` to test installation and the application before running the automatic publication workflow. The installer does not add a service, startup task, or firewall rule.

### Packaging metadata repair

The earlier build failed because Electron Packager could not infer an author for Windows company metadata. This revision includes `author: "resrge"` in `package.json` and sets `win32metadata.CompanyName` explicitly. A regression test exercises the installed Packager's actual metadata resolver. The Python helper remains unchanged.

## GitHub source and automatic updates

The normal builder publishes source and releases to **`resrge/Uninstallr`**. Follow [GITHUB.md](docs/GITHUB.md) for the workflow and recovery commands. For the next update, change the package version, then run the builder again:

```powershell
npm.cmd version 0.1.0-alpha.2 --no-git-tag-version
.\build-installer.cmd
```

The package and lockfile versions stay together, and the builder creates the matching commit and release tag. The optional `configure:updates` command only saves the update repository in the project; it does not publish anything. No configuration command is needed for the supplied `resrge/Uninstallr` target.

In a configured, packaged Windows app, automatic checking is enabled by default. The first check is attempted about **10 seconds after startup**, then every **6 hours while the app is open**; scheduled checks are skipped while an operation or confirmation is active. A newer eligible release downloads automatically. Its expected filename, size, and SHA-256 are checked before the app offers **Restart to update**, and the cached file is checked again before launch. The expected SHA-256 must come from GitHub's asset digest or the release's matching `latest.json`; if both are present they must agree.

You choose when to restart. Update installation is blocked during a scan, confirmation, or uninstall queue. The installer waits for the original app process and helper to exit normally; it does not force-close a running vendor uninstaller. Source runs, demo mode, and browser previews do not check GitHub. Settings provides a manual check and a switch for automatic checking. With the default `auto` channel, alpha builds use preview releases; stable builds use stable releases.

The portable packaged build can also check for updates. **Restart to update** applies the per-user Inno installer in its current application directory and creates the Windows uninstall entry there.

Builds without a configured repository remain usable with updates unavailable. The packager can infer a valid GitHub `origin` when both configured repository fields are empty, but explicitly configuring it makes the release source clear. The updater needs public releases and does not embed a GitHub token.

## Check the project

```powershell
npm.cmd test
npm.cmd run doctor
```

Tests cover command/identity boundaries, stale and single-use plans, protected entries, queue behavior, local state failures, helper lifetime coordination, update validation and download failures, packaging metadata, publication guards and recovery, and a real Node-to-Python round trip using demo data. They do not uninstall actual applications, publish to a live GitHub account, or perform a Windows installer lifecycle.

See `docs/VALIDATION.md` for this build's recorded results and `docs/WINDOWS-VALIDATION.md` for the outstanding Windows checks.

## Source layout

| Directory | Contents |
| --- | --- |
| `src/main` | Electron entry point, preload bridge, helper client, queue, update service, validation, and local state |
| `src/renderer` | Plain HTML/CSS/JavaScript interface and explicitly labelled browser sample preview |
| `helper` | Python entry point, providers, plan engine, and demo backend |
| `tests` | Node and Python behavioral tests |
| `scripts` | Environment checks, Python bundling, portable and installer builds, GitHub publication, and update repository configuration |
| `installer` | Inno Setup script and application-exit coordination |
| `assets` | Application icon source and Windows icon |
| `docs` | GitHub publishing commands, architecture, protocol, and validation records/checklist |

Open `src/renderer/index.html` directly in a browser to inspect the sample interface without starting Electron. The browser preview cannot scan or uninstall applications. Local Electron/Python development is the route for testing the integrated application.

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
