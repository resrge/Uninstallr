# Uninstallr local protocol (alpha 1)

The Electron main process owns a Python child over private stdin/stdout. There is no HTTP server or listening network port. Each request and reply is one UTF-8 JSON line; stderr is diagnostics only. Development launches `python -u helper/main.py` (or `--demo` explicitly); a packaged build launches `resources/helper/uninstallr-helper.exe` with the adjacent `_internal` runtime intact. GitHub update requests belong to Electron main and do not travel through this helper protocol.

Request: `{ "id": "unique-id", "method": "inventory", "params": {} }`.
Reply: `{ "id": "unique-id", "ok": true, "result": {} }` or `{ "id": "unique-id", "ok": false, "error": {"code":"ERROR_CODE", "message":"Readable error"} }`.

Before serving requests on Windows, the helper opens and holds the shared `Local\Uninstallr.DesktopRunning` lifetime marker. This also applies to Windows demo mode. Marker creation failure writes a clear diagnostic to stderr and exits with status `2`; it does not fall back to an unmarked live session. Normal exit and service exceptions close the handle. Other platforms skip this Windows marker. It is not an exclusive-instance lock and does not change the JSONL message format.

## Methods

- `hello`: returns `{version, platform, demo}`.
- `inventory` with `{includeWinget:false}`: returns `{platform,demo,scannedAt,apps,sources}`. Source statuses are `ready`, `unavailable`, `skipped`, or `error` with `id`, `label`, `message`, and `count`. Every app has `id`, `name`, `version`, `publisher`, `source` (`win32`, `store`, `winget`), `scope` (`user`, `machine`, `unknown`), `installLocation` (string or null), `sizeBytes` (number or null), `installedAt` (string or null), `canUninstall` (boolean), `reason` (string or null), `tags` (string array), `identity` (human readable source identity).
- `plan` with `{appIds:[...],silent:false}`: returns `{planId,createdAt,expiresAt,items,warnings}`. Each item has `appId`, `name`, `source`, `scope`, `commandPreview`, `requiresElevation`, `warnings`. Helper resolves IDs from its current inventory, refuses disabled records, and stores a short-lived single-use plan. Mixed WinGet/native batches are rejected because WinGet is an alternate view and cross-source identity is not proven. Plan may not accept executable paths or command text from its caller.
- `execute` with `{planId,appId}`: runs one item from an already reviewed plan. Main invokes this only after native confirmation. Revalidate installation and command identity before executing; each item is consumed once. Returns `{appId,name,status,exitCode,message,rebootRequired,startedAt,finishedAt}`. Status is `removed`, `completed`, `failed`, `cancelled`, `demo`, or `skipped`. `completed` means the uninstaller exited but removal is unverified. Do not kill a running uninstaller on a generic timeout. Nonzero/ambiguous results stop the batch. No automatic escalation of the whole application.
- `scanLeftovers` with `{appIds:[...]}`: returns `{candidates,warnings,scannedAt}`. Each candidate has `appId`, `appName`, `path`, `kind`, `confidence`, `reason`, `exists`. Read-only, strict bounded app-owned paths. No deletion API in alpha 1. Missing proof of ownership means skip. Never walk a whole disk, registry, publisher root, junction, or system directory.

Uninstallr's own Win32 and WinGet entries are protected in inventory and command validation. They have `canUninstall:false` and a reason directing the user to close Uninstallr and remove it through Windows Settings. The exact name/key rules are documented in [ARCHITECTURE.md](ARCHITECTURE.md). An attempted protected operation raises `PROTECTED`; changing a renderer selection cannot bypass the helper rule.

## Renderer bridge

`window.uninstallr` is an allowlisted bridge with promises:

- `getInfo()` => `{version,platform,demo,helperReady,helperError,settings:{includeWinget,updateAutoCheck},storageWarning}`
- `getInventory({includeWinget?})` => inventory above
- `createPlan({appIds,silent})` => plan above
- `runPlan({planId})` => `{started,cancelled?}`; main process native confirmation is mandatory for live operation
- `stopQueue()` => `{stopping:boolean}`; stops after current item finishes
- `getHistory()` => array of execute results with `id` and `demo`
- `scanLeftovers({appIds})` => report above
- `exportReport({kind:'inventory'|'history'|'leftovers'})` => `{saved,cancelled?,fileName?}` via native save dialog
- `onQueueEvent(callback)` => unsubscribe function
- `getUpdateState()` => update state below
- `checkForUpdates()` => the resulting update state; checks and automatically downloads a newer eligible release
- `setUpdatePreferences({autoCheck:boolean})` => update state after saving the preference
- `installUpdate()` => `{started:true}` after the verified installer has launched; otherwise rejects with a readable error
- `onUpdateEvent(callback)` => unsubscribe function; each event contains the complete update state

Queue events: `{type:'started',total}`, `{type:'item-started',appId,index,total}`, `{type:'item-finished',result,index,total}`, `{type:'finished',stopped,results}`. Main rejects concurrent scans or plans while a batch runs. Uninstaller cancel/error/ambiguous completion stops remaining work. Demo data and simulated results are explicitly labelled. UI sample mode is for viewing only when the Electron bridge is unavailable and must state that no machine scan occurred.

All bridge calls validate the sending window, frame, and local renderer URL in main. Update methods expose no arbitrary network request, filesystem path, or process-launch argument. Manual checks, preference changes, and update installation require the application to be idle; a scan, confirmation, or running uninstall queue blocks them. Downloads already in progress do not authorize a restart.

## Update state and events

`onUpdateEvent` receives the same snapshot shape as `getUpdateState()`:

| Field | Meaning |
| --- | --- |
| `status` | `disabled`, `not-configured`, `idle`, `checking`, `none`, `available`, `downloading`, `ready`, `installing`, or `error` |
| `currentVersion` | Running application's normalized semantic version |
| `repository` | Configured `owner/repository`, or `null` |
| `channel` | Resolved `stable` or `preview` channel |
| `autoCheck` | Persisted automatic-check preference |
| `progress` | Download fraction from `0` to `1`, or `null` when unavailable |
| `downloadedBytes`, `totalBytes` | Download progress counts; `0` before known |
| `version` | Selected update version, or `null` |
| `releaseNotes` | Plain release-body text, limited to 20,000 characters |
| `checkedAt` | ISO timestamp of a completed release-list check, or `null` |
| `error` | Readable error string, or `null` |
| `message` | Human-readable summary of the state |

`disabled` applies to source, demo, and unsupported platform runs, which do not contact GitHub. `not-configured` means packaged updates lack a valid repository. `available` precedes automatic download; only `ready` permits the explicit **Restart to update** action. An `installing` event reports successful preparation to launch, not proof that the Windows installation has completed.

Automatic checks are attempted about ten seconds after window creation and every six hours while open, provided main is idle and `autoCheck` is enabled. Turning automatic checking off persists the preference and cancels an active update request. Manual checking remains available. The repository and channel are build configuration, not renderer-controlled preferences.

The main process requires a newer eligible public release, the exact versioned x64 installer asset, and a valid SHA-256 from GitHub's asset digest or matching `latest.json`. A present manifest and digest must agree. Downloads and cached files are checked for their declared size, checksum, and executable header; the file is verified again immediately before launch. Errors are surfaced in update state without invoking the installer.

## Installer handoff

`installUpdate()` supplies no caller arguments. Main derives the original PID, current executable directory, and local log location, launches the checked EXE with `shell:false`, and passes:

| Switch | Contract |
| --- | --- |
| `/SILENT /SUPPRESSMSGBOXES /NORESTART` | Run the approved update without the interactive setup wizard or an automatic reboot |
| `/UPDATEPID=<pid>` | Capture and wait for the original Electron process handle; fail safely on invalid identity or access errors |
| `/DIR=<current-directory>` | Apply the installation at the running application's directory, including a custom install location |
| `/RELAUNCH` | Relaunch only after the original process/helper have exited and installation succeeds |
| `/LOG=<updates-directory>\install.log` | Record the installation locally for diagnosing a failure after the app closes |

Setup waits at most sixty seconds for the original process and the helper marker, then fails without force-terminating them if either remains. Main quits only after the installer process successfully launches. A portable packaged app can use the same handoff; it becomes a registered per-user installation in its current directory. Manual installation and uninstallation instead ask the user to close Uninstallr first when its helper marker is present.
