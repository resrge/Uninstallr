# Uninstallr local protocol (Rust alpha.3)

The Electron main process owns the compiled Rust helper over private stdin/stdout. There is no HTTP server or listening network port. Each request and reply is one UTF-8 JSON line; stderr is diagnostics only. The migration preserves the five methods and result schemas used by the Electron UI. GitHub update requests belong to Electron main and do not travel through this helper protocol.

| Launch context | Executable |
| --- | --- |
| Windows development | `helper/target/x86_64-pc-windows-msvc/debug/uninstallr-helper.exe` |
| Linux/macOS demo development | `helper/target/debug/uninstallr-helper --demo` |
| Packaged Windows application | `resources/helper/uninstallr-helper.exe` |

`npm start` and `npm run demo` build the development helper first. `--demo` explicitly selects sample data and is required for a helper session on a non-Windows host. Packaged demo mode also passes this flag. Development may select one absolute compiled executable through `UNINSTALLR_HELPER`; packaged builds always use their own resources. No Python or `_internal` runtime is loaded.

The root `package.json` version is validated and embedded by Cargo's build script. The root version, the package version in `helper/Cargo.toml`, and the helper's own `helper/Cargo.lock` entry are synchronized before a build or publisher `prepare`. `--version` prints only this compiled version and exits. Electron requires `hello.version` to match its own package version before enabling the helper.

Request: `{ "id": "unique-id", "method": "inventory", "params": {} }`.
Reply: `{ "id": "unique-id", "ok": true, "result": {} }` or `{ "id": "unique-id", "ok": false, "error": {"code":"ERROR_CODE", "message":"Readable error"} }`.

Requests must be JSON objects. `id` is a string of 1–128 Unicode characters, `method` is a string, and `params` is an object; an omitted `params` means `{}`. Unknown methods return `UNKNOWN_METHOD`. Malformed JSON or invalid UTF-8 returns `INVALID_JSON` without executing a method, and the next complete line can still be processed. A request that cannot supply a valid ID receives `id:null` in its error reply.

Each input frame is limited to 65,536 **bytes**, including a trailing newline when present. The helper reads at most one additional byte to detect overflow, writes one `REQUEST_TOO_LARGE` reply, and exits with status `2`; it never treats the remainder as another command. A final valid JSON frame at EOF is accepted without a newline. Replies are flushed individually. Output failures end the connection instead of continuing a partially delivered protocol session.

Before serving requests on Windows, the helper opens and holds the shared `Local\Uninstallr.DesktopRunning` lifetime marker. This also applies to Windows demo mode. Marker creation failure writes a clear diagnostic to stderr and exits with status `2`; it does not fall back to an unmarked live session. The Rust lifetime guard closes its owned handle through `Drop` when service ends. Other platforms skip this Windows marker. It is not an exclusive-instance lock and does not change the JSONL message format.

## Methods

- `hello`: returns `{version, platform, demo}`.
- `inventory` with `{includeWinget:false}`: returns `{platform,demo,scannedAt,apps,sources}`. Source statuses are `ready`, `unavailable`, `skipped`, or `error` with `id`, `label`, `message`, and `count`. Every app has `id`, `name`, `version`, `publisher`, `source` (`win32`, `store`, `winget`), `scope` (`user`, `machine`, `unknown`), `installLocation` (string or null), `sizeBytes` (number or null), `installedAt` (string or null), `canUninstall` (boolean), `reason` (string or null), `tags` (string array), `identity` (human readable source identity).
- `plan` with `{appIds:[...],silent:false}`: returns `{planId,createdAt,expiresAt,items,warnings}`. Each item has `appId`, `name`, `source`, `scope`, `commandPreview`, `requiresElevation`, `warnings`. The helper resolves IDs from its current inventory, refuses disabled records, and stores a ten-minute, single-use plan. A scan invalidates existing reviews. Mixed WinGet/native batches and ambiguous MSI product contexts are rejected. The caller cannot supply executable paths or command text.
- `execute` with `{planId,appId}`: runs one item from an already reviewed plan. Main invokes this only after native confirmation. Each item is consumed before refreshing the installation and comparing its command/executable fingerprint; failed, cancelled, stale, or skipped attempts also require a new plan to retry. Returns `{appId,name,status,exitCode,message,rebootRequired,startedAt,finishedAt}`. Status is `removed`, `completed`, `failed`, `cancelled`, `demo`, or `skipped`. `completed` means the uninstaller exited but removal is unverified. Do not kill a running uninstaller on a generic timeout. Nonzero/ambiguous results stop the batch. No automatic escalation of the whole application.
- `scanLeftovers` with `{appIds:[...]}`: returns `{candidates,warnings,scannedAt}`. Each candidate has `appId`, `appName`, `path`, `kind`, `confidence`, `reason`, `exists`. Read-only, strict bounded app-owned paths after confirmed removal in this helper session. There is no deletion API. Missing proof of ownership means skip. Never walk a whole disk, registry, publisher root, junction, or system directory.

`appIds` contains 1–50 distinct strings, each 1–160 characters long. `includeWinget` and `silent` accept booleans only. IDs retain the existing `source:` plus 24-character SHA-256 prefix of the exact UTF-8 source identity. Plans use OS-random tokens, retain at most 20 reviews, and enforce expiry with a monotonic clock. An already-running operation can finish after expiry; the next item cannot begin from that expired plan. Private source records, commands, and executable fingerprints never become caller-supplied execution parameters.

Before launch, a fingerprint read error fails the attempt instead of accepting an unknown file identity. WinGet export omission never confirms removal. MSI exit codes `3010` and `1641` set `rebootRequired`; `1602` and `1223` report cancellation. These are operation results, while missing, expired, or already-used reviews return protocol errors. `startedAt` and `finishedAt` accompany an attempted operation even when revalidation fails.

Alpha.3's vendor UAC path uses the same `execute` request and result schema. After a normal launch fails specifically with Windows error `740`, the helper may request `runas` once for the validated vendor executable and original argument tail. A declined UAC request returns `status:"cancelled"`, `exitCode:1223`, and a `message` explaining that administrator permission was declined or cancelled and the vendor uninstaller did not start. Activity retains that detail. The item is already consumed and main stops the batch; neither layer silently retries it.

For an accepted launch with a process handle, `execute` stays pending until that process exits and normal verification completes. A successful launch without an observable process produces a `failed` operation with `UNINSTALL_UNOBSERVED` in its message. A wait/exit observation error similarly reports `OBSERVATION_FAILED`. Those failures mean the uninstaller may still be running; they do not prove launch failure or removal. No automatic retry follows. The caller cannot select an elevation verb, supply a different executable/argument tail, or elevate Electron/the helper through this protocol. Appx, WinGet, and MSI requests retain their existing contracts.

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

For the Rust upgrade, a successful installation's `CurStepChanged(ssDone)` callback attempts to remove only `{app}\resources\helper\_internal`, the obsolete runtime directory. Failed, cancelled, or rolled-back installs retain that directory; an unsuccessful cleanup is logged without changing the successful install result. The native helper keeps the same lifetime-marker name and JSONL interface, so the earlier installed application's updater can hand off to this installer. This compatibility is an implementation contract; the Windows checklist still requires executing the upgrade and observing the new helper launch successfully.
