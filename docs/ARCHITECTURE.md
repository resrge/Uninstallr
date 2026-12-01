# Architecture

Uninstallr 0.1.0-alpha.1 separates the desktop interface, the application coordinator, and Windows operations. This source project includes portable packaging, a per-user Inno Setup installer, and a configurable GitHub release updater. Its actual Windows install, upgrade, and uninstall lifecycle remains to be validated.

## Responsibilities

| Component | Owns | Boundary |
| --- | --- | --- |
| Electron renderer | Inventory, filtering, selection, review, progress, reports | Local content only; no direct Node.js or filesystem access |
| Electron main / Node.js | Narrow IPC bridge, Python process lifecycle, native confirmation, sequential queue, local history, save dialogs, GitHub updates | Validates requests, owns the running queue, and controls update URLs, downloads, and installer launch |
| Python helper | Windows inventory, source identities, short-lived plans, command validation, uninstall invocation, post-operation verification, read-only leftover candidates, lifetime marker | Private JSON lines over stdin/stdout; no listening port |
| Inno Setup | Per-user application files, shortcuts, Windows uninstall entry, upgrade coordination | Uses the stable application identity and waits for the original application and helper to exit |

Electron includes its own Node.js runtime for the main process. Python contributes Windows-oriented system code and a separate unit-testable boundary. No HTTP server, web account, database server, or Python framework is required.

The renderer remains sandboxed with context isolation and Node.js integration disabled. Its preload exposes individual operations, never a raw IPC interface or an arbitrary command runner. Renderer networking, external navigation, and new external windows are blocked. The trusted main process uses Node's `fetch` for the updater; this is separate from the renderer's blocked Electron session requests. This follows [Electron's security guidance](https://www.electronjs.org/docs/latest/tutorial/security).

## Discovery

Win32 discovery reads uninstall metadata from the current-user and machine registry locations in both registry views. Registry entries provide identity and installer metadata; reported sizes are estimates, and a missing size stays unknown. Uninstall metadata is not proof that every referenced path is exclusively owned by the application. Microsoft's [uninstall registry property reference](https://learn.microsoft.com/en-us/windows/win32/msi/uninstall-registry-key) describes the standard MSI fields.

Microsoft Store discovery uses the current user's installed Appx packages. It does not enumerate other accounts, remove provisioned packages for future users, or use DISM to alter the Windows image. Frameworks, resource packages, and protected packages are not ordinary removable applications. See [Get-AppxPackage](https://learn.microsoft.com/en-us/powershell/module/appx/get-appxpackage?view=windows-11) and [Remove-AppxPackage](https://learn.microsoft.com/en-us/powershell/module/appx/remove-appxpackage?view=windows-11).

Optional WinGet discovery reads the documented JSON export format. It does not parse localized terminal tables. WinGet matches installed application metadata to a configured source; export is not a complete inventory of every installed program. Its entries are an alternate view and may overlap Win32 or Store entries. Alpha 1 does not claim to have deduplicated those identities. A removal plan therefore cannot mix WinGet and native records. See [WinGet export](https://learn.microsoft.com/en-us/windows/package-manager/winget/export).

## An uninstall is a reviewed plan

1. The renderer sends selected app IDs and the requested installer mode.
2. The helper resolves the IDs against discovered records and creates a time-limited, single-use plan. It does not accept a path or command supplied by the renderer.
3. The app shows each resolved operation and its warnings. The Electron main process asks for native confirmation before live execution.
4. Each operation revalidates its installation identity before invoking an approved installer path. A changed, missing, protected, ambiguous, or expired record is rejected or skipped.
5. Operations run sequentially. Stop means stop after the current installer finishes; it does not terminate a vendor installer midway through a change.
6. Results distinguish confirmed removal from an installer that returned without proof of removal. Cancellation, failure, and ambiguous completion halt remaining work.

MSI removal uses the exact product code and `/norestart`. A vendor EXE is allowed only when its executable can be resolved conservatively. Arbitrary shell wrappers, ambiguous unquoted paths, and command text from the UI are not an escape hatch. Store and WinGet operations use fixed trusted command entry points and validated identifiers. [Microsoft's installer options](https://learn.microsoft.com/en-us/windows/win32/msi/standard-installer-command-line-options) document MSI removal and reboot controls; [WinGet uninstall](https://learn.microsoft.com/en-us/windows/package-manager/winget/uninstall) documents its own matching and installer flags.

The whole Electron application does not automatically run as administrator. Some vendor installers can show their own UAC prompt. Operations that require a different elevation mechanism may be unavailable in this alpha; a permission error is reported instead of silently broadening privileges.

The helper refuses to uninstall Uninstallr itself while it is running. A Win32 record is protected if its case-insensitive display name is exactly `Uninstallr` or its uninstall key is `{C2ABE5C0-ED02-4E2E-A0A4-92E6C24D4753}_is1`. WinGet IDs exactly `Uninstallr` or ending in `.Uninstallr` receive the same protection. The rule is enforced in both inventory and command validation; unrelated names that merely contain those letters are not matched. The user must close Uninstallr and remove it through Windows Settings.

## Leftover review

Alpha 1 reports bounded candidate paths associated with selected applications. It performs no cleanup deletion, registry cleaning, disk-wide sweep, or publisher-wide folder removal. A path match is a lead to review, not proof that the contents are disposable. Shared folders, system paths, links and junctions, and insufficient ownership evidence must be excluded. The report preserves the reason for each candidate.

A future cleanup version needs its own reviewed plan, stronger ownership evidence, a recoverable quarantine/recycle mechanism where possible, and Windows tests for junction and reparse-point races. Those are separate from running an application's own uninstaller.

## State, privacy, and demo mode

Application settings and history are local, with separate `live` and `demo` directories under Electron's per-user application-data directory. Inventory and reports can contain installed application names and user-specific paths, so exports are explicit save-dialog actions. The application has no telemetry endpoint or automatic report upload. GitHub updates fetch release metadata and installer assets, and optional WinGet operations may contact their configured package source. Neither update requests nor WinGet discovery uploads the local activity history or JSON reports.

Electron demo mode uses explicit sample data and simulated operations. A plain browser preview also identifies itself as a sample preview. Neither is evidence of a Windows scan. Source builds, demo mode, and non-Windows runs do not perform GitHub update checks.

## GitHub update boundary

`package.json` holds the update owner, repository, and channel. `npm.cmd run configure:updates -- OWNER REPOSITORY auto` validates and saves this configuration. During packaging, a valid GitHub `origin` can supply the owner/repository when both fields are empty. The resolved configuration is written to `resources/update-config.json`; an unconfigured build still has this file and exposes an unavailable update state. The updater uses public GitHub Releases without embedding a token. [GITHUB.md](GITHUB.md) describes the publishing workflow.

Update checking is enabled only for a packaged Windows x64 application outside demo mode. This includes the portable package. With automatic checking enabled, main attempts a check about ten seconds after creating the window and then every six hours while open. Each scheduled attempt is skipped while a scan, confirmation, or uninstall queue is active. The preference is stored locally; the user can turn automatic checking off or request a manual check.

The service fetches up to 100 published releases from the configured repository and compares semantic versions. It ignores drafts, malformed release metadata, and versions that are not newer. The stable channel excludes prereleases. The preview channel also allows prereleases; `auto` resolves to preview for the current alpha and to stable for a stable build.

The selected release must contain exactly one uploaded `Uninstallr-<version>-Setup-x64.exe` with a positive size no greater than 1 GiB. Its download URL must identify the configured GitHub owner, repository, tag, and exact filename. Requests use HTTPS and restrict redirects to approved GitHub API and release-asset hosts. The renderer cannot supply an alternate download URL, executable path, process ID, or installation directory.

An expected SHA-256 is required from GitHub's asset digest or the release's `latest.json`. A supplied manifest must match the version, filename, platform, architecture, and size. If both checksum sources are present they must agree. The updater streams the asset into a unique temporary file under the per-user `updates` directory, checks its size, SHA-256, and `MZ` executable header, and only then exposes it as ready. Cached installers are rechecked before reuse and immediately before launch. These checks establish agreement with the trusted release metadata; they do not replace publisher code signing. See the [GitHub Releases API](https://docs.github.com/en/rest/releases/releases) and [release assets API](https://docs.github.com/en/rest/releases/assets).

Download completion never installs an update by itself. **Restart to update** invokes a main-process operation that refuses to run during a helper operation, confirmation, or queue. Main launches the verified Inno installer without a shell, supplies its own PID and executable directory, then closes normally. The installer uses `/SILENT /SUPPRESSMSGBOXES /NORESTART /UPDATEPID=<pid> /RELAUNCH /DIR=<current-directory> /LOG=<log-path>`. It waits for the captured original process and helper marker, installs into the existing directory, and relaunches only after a successful update. Applying an update to a portable package also registers that directory as a per-user Inno installation.

The cache and installer log remain local under `updates`; updates do not upload installed-application lists, history, or exports. Metadata, download, checksum, and launch failures leave the current application available and expose a readable update error. An Inno failure after the old process exits requires inspecting the local installation log; it must not be described as a completed upgrade without Windows evidence.

## Helper and installer lifetime coordination

On Windows, every helper opens `Local\Uninstallr.DesktopRunning` with `CreateMutexW(None, False, name)` before creating either its live or demo backend. A pointer-sized handle stays open throughout JSONL service and closes through a context manager when service ends. Failure to create this marker stops helper startup. Non-Windows demo sessions skip it.

The named mutex is an existence marker, not exclusive ownership. Multiple helpers may open it; the object remains until the last handle closes. Electron's separate single-instance lock controls desktop instances. This follows Microsoft's documented [CreateMutexW](https://learn.microsoft.com/en-us/windows/win32/api/synchapi/nf-synchapi-createmutexw) and [CloseHandle](https://learn.microsoft.com/en-us/windows/win32/api/handleapi/nf-handleapi-closehandle) behavior.

Manual installation and uninstallation refuse to proceed while this marker exists. An in-app update starts Setup before quitting, so it uses custom installer code instead of an early `AppMutex` check. Setup captures the original PID's process handle at startup when it is still running, verifies that process's executable identity and target directory, and waits up to sixty seconds for it and the helper marker to disappear. A process that already exited is accepted, but the helper marker must still disappear. Holding the original handle avoids following a later reused PID. Errors or timeout stop installation; there is no `taskkill`, automatic Restart Manager shutdown, or forced vendor-uninstaller termination. If a helper failed while an Electron window remains, manual setup can still encounter ordinary file-in-use errors; the marker does not claim to enumerate every remaining Electron process.

## Build boundary

Development needs Node.js 22.12+ and Python 3.11+. Windows builds require x64 Node.js, CPython 3.11–3.14 x64, and Inno Setup 7.0+ for installer compilation. The chosen development dependencies are pinned in the project. Packaging uses Electron Packager 20.2.0 and PyInstaller 6.22.3.

The Python build is a console-capable one-directory bundle because the protocol needs standard input and output. Electron starts it with a hidden child window. Its `_internal` directory must remain beside the helper executable. The packager copies the whole helper directory to `resources/helper` outside `app.asar`. Development reads the helper version from `package.json`; the Windows build generates that version into the frozen helper and checks its `--version` output, so the app and helper share the release version.

`build-installer.cmd` launches the Windows PowerShell builder with an execution-policy override limited to that process. The builder checks the available tools, prepares the project's isolated `.venv`, installs pinned dependencies, runs tests, rebuilds the helper, creates the portable application and ZIP, and compiles the Inno script. It stages the EXE and writes its `.exe.sha256` file and `latest.json`, publishing the manifest into `dist/installer` last. A failed command stops the build instead of reporting a successful installer. The package version is the release version; change it before building another release as described in [GITHUB.md](GITHUB.md).

The installer requires Inno Setup 7.0 or newer and sets `SetupArchitecture=x64`, independently of its `x64os` installation-mode restriction. It uses Inno 7's pointer-sized `HANDLE` type with fixed-width `DWORD` and `BOOL` Windows API arguments; update PIDs are validated over the DWORD range. The builder discovers either compiler edition through all PATH matches, both Program Files roots, per-user folders, and both registry views, including the `Inno Setup 7 (32-bit)` identity. Existing `/D` command-line defines work with both Inno 7.0 and 7.1. The installer guards required portable resources, including the helper runtime and update configuration. It copies the complete portable layout to `%LOCALAPPDATA%\Programs\Uninstallr` by default, uses the stable AppId `{C2ABE5C0-ED02-4E2E-A0A4-92E6C24D4753}`, and targets native Windows 11 x64 with `PrivilegesRequired=lowest`. Upgrades reuse the installation directory and shortcut choices. Uninstallation removes files tracked by Inno's log; it does not recursively wipe the application directory or delete per-user settings, history, reports, or unrelated files. See [Inno's privilege modes](https://jrsoftware.org/ishelp/topic_setup_privilegesrequired.htm) and [application identity](https://jrsoftware.org/ishelp/topic_setup_appid.htm).

The EXE and application remain unsigned; no certificate or Authenticode signing stage is supplied. A checksum and update manifest are generated, but Windows build, install, upgrade, and removal evidence is still required. See [Electron Packager options](https://electron.github.io/packager/main/interfaces/Options.html), [PyInstaller usage](https://pyinstaller.org/en/stable/usage.html), and [WINDOWS-VALIDATION.md](WINDOWS-VALIDATION.md). PyInstaller must run on Windows to create the Windows helper; a Linux build cannot certify that executable.
