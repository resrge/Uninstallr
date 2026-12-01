# Windows validation for the Rust alpha.3 release

This checklist is for a disposable native Windows 11 x64 VM with a recoverable snapshot. It is not a record of passed Windows tests. The Rust port and alpha.3 vendor-launch policy have portable tests and MSVC-target source checks; a Linux demo or `cargo check` does not execute Windows registry views, Appx deployment, vendor installers, UAC, the packaged Windows executable, or the Inno install/update/uninstall lifecycle. These native checks still need to be completed for this revision, including real administrator consent, alternate credentials, and cancellation.

Keep the same signed-in user for inventory and uninstall tests. Capture the Windows build, privilege level, Node/Electron/WinGet/Inno versions, `rustc --version --verbose`, Cargo version, MSVC/Windows SDK versions, helper `--version`, and the installed test application's version with every result. Use purpose-built test applications and disposable data. For update checks, use a public test repository you control and two distinct application versions; do not replace published production assets to simulate a failure.

Use `build-installer.cmd --local-only` for installer and application testing. The normal launcher, including double-clicking it, automatically pushes source and publishes to the public `resrge/Uninstallr` repository after a successful build. Use a separate checkout and local-only builds for another update-test repository. The publication checks below are separate from local packaging checks.

## Environment and packaging

- [ ] After `npm.cmd run build:helper:dev`, `npm.cmd run doctor` finds the intended Node.js, Electron runtime, pinned Rust toolchain, committed Cargo inputs, and current development helper.
- [ ] The installer builder accepts Node.js 22.12+ x64, Rust 1.100.1 `x86_64-pc-windows-msvc`, the MSVC x64/x86 build tools and Windows SDK, Git for Windows, and Inno Setup 7.0+. Unsupported versions, a GNU/ARM Rust host, missing target libraries, or a failed native-link probe stop the build before JavaScript dependency installation.
- [ ] Development starts from a path containing spaces and a non-ASCII username.
- [ ] `npm.cmd test` executes the Rust tests on Windows, builds the ordinary native JSONL executable, and then passes the Node bridge/application tests. Record this separately from an MSVC-target `cargo check` on another host.
- [ ] `build-installer.cmd --local-only` reports its final result without performing GitHub account checks or publication; adding `--no-pause` returns the underlying success/failure status to a terminal.
- [ ] Copying this source over a disposable earlier checkout moves only the fixed obsolete helper-file allowlist into `build/legacy-python-backup/migration-*`. Local file edits are preserved byte-for-byte, the backup is ignored by Git/packaging, and an old `.venv` or system Python installation remains untouched. A repeated build performs no additional migration.
- [ ] Migration and canonical-version synchronization finish before publisher `prepare` fingerprints the source. The helper version in `package.json`, `helper/Cargo.toml`, and the helper's own `helper/Cargo.lock` entry agrees; direct Cargo use refuses a stale version/lock instead of embedding a fallback. The npm `version` hook keeps the three release-version entries aligned without unlocking dependencies.
- [ ] `build-installer.cmd --local-only --skip-dependencies` reuses `node_modules` and still runs tests and packaging. Cargo retains `--locked` and can fetch missing locked crates; missing lockfiles, missing npm dependencies, or failed tests stop the build.
- [ ] Inno Setup 7 is discovered when only its x64 edition is installed, when only its x86 edition is installed per user under `Inno Setup 7 (32-bit)`, and when an older Inno 6 compiler appears first on PATH.
- [ ] An Inno compiler in a custom absolute path is found through `UNINSTALLR_ISCC`; a relative override is refused.
- [ ] Inno 6 alone is refused during preflight. Record the selected ISCC version/path printed by the builder.
- [ ] For an ISCC build without numeric file-version metadata, the fallback identifies a valid 7.1+ response or the known 7.0 legacy banner, and rejects unrelated errors or timeouts. A legacy result is labeled `7.x (exact version unavailable)`.
- [ ] Compile with Inno 7.0 and a current stable 7.x compiler where available. The output Setup executable itself is x64 with either compiler edition.
- [ ] Test `/UPDATEPID` with a valid running app, an exited process, zero, a negative number, leading zeroes, and a value above 4294967295; invalid identifiers never enter the wait/installation path.
- [ ] `npm.cmd run build:helper` builds the Rust release target and stages `build/resources/helper/uninstallr-helper.exe`, `build-info.json`, `THIRD-PARTY-NOTICES.txt`, and the `licenses` directory. There is no new `_internal` directory. The native helper's `--version` agrees with `package.json`.
- [ ] Inspect the helper PE architecture/imports and run it from a clean folder: it is x64 and does not load Python or a separately installed MSVC CRT. The builder applies `target-feature=+crt-static`, including when the launching shell has other Rust flags configured.
- [ ] Altering the staged EXE, build record, release version, or Rust build input causes `npm.cmd run build:win` to rebuild/reject the stale helper instead of packaging it under a new version.
- [ ] `npm.cmd run build:win` creates the portable directory and ZIP, with the native helper, its notices/build record, and `update-config.json` outside `app.asar`. Rust source, target caches, source backups, Python files, and a `.venv` are absent from the package.
- [ ] `build-installer.cmd --local-only` produces the versioned Setup EXE, its `.exe.sha256` file, and `latest.json` under `dist/installer`. Independently compute the EXE SHA-256 and confirm that both generated metadata files match its version, filename, and size.
- [ ] Removing a required resource from a disposable package makes Inno compilation fail with a clear error; it does not produce a partial installer.
- [ ] Extract to a new directory, close developer terminals, and start the portable EXE on a machine with no Python, Node.js, Rust, or Visual Studio development installation.
- [ ] The helper can complete `hello`, inventory, and a harmless demo sequence from the packaged app; no unwanted console window remains.
- [ ] Missing or quarantined helper files produce a clear error, with live actions disabled and no automatic sample inventory presented as real.
- [ ] Replacing the helper with a different-version executable causes the `hello` handshake to fail visibly. A packaged app ignores `UNINSTALLR_HELPER`; a deliberate development override accepts only one absolute compiled executable path.

## Uninstallr's own installer lifecycle

- [ ] Run Setup as a normal signed-in user. It uses `%LOCALAPPDATA%\Programs\Uninstallr` by default and does not request administrator elevation.
- [ ] Start Menu launch/uninstall entries and the current user's Windows uninstall entry are correct. The optional desktop shortcut and launch-after-install checkbox begin unchecked.
- [ ] A custom install directory containing spaces works. A subsequent manual upgrade reuses it and retains shortcut choices under the stable AppId.
- [ ] Reinstalling or upgrading does not create duplicate Windows uninstall entries. The displayed version and application/helper versions agree.
- [ ] Upgrade from the prior Python-helper package to the Rust package in both default and custom directories. The old helper exits normally, the new native helper answers `hello`, and settings, history, shortcuts, and unrelated sibling files remain.
- [ ] A successful upgrade reaches `CurStepChanged(ssDone)` and removes only the obsolete `{app}\resources\helper\_internal` subtree. A failed, cancelled, or rolled-back upgrade retains the old runtime. A locked/inaccessible legacy file is logged as an incomplete cleanup without changing a successful Rust installation into an install failure.
- [ ] In a disposable upgrade fixture, an `_internal` reparse point or a reparse point below it is removed without traversing or deleting its external target. A sentinel file outside that owned subtree survives.
- [ ] A running live or Windows demo helper blocks manual installation and uninstallation. Closing the app normally allows them to proceed.
- [ ] The installer never closes a running uninstall queue or vendor process through Restart Manager, `taskkill`, or a forced termination.
- [ ] After closing Uninstallr, uninstall through Windows Settings. Packaged files and owned shortcuts are removed; settings, history, exported reports, and an unrelated test file placed in the application directory remain.
- [ ] Reinstalling after removal can read the retained settings/history. Live and demo data stay separate.
- [ ] Confirm the installer's native x64 and Windows 11 minimum-version restrictions on appropriate disposable hosts; Windows 10, x86, and ARM64 are outside this package's support scope.
- [ ] Record Windows' behavior for the unsigned executable and installer. No successful Authenticode verification or publisher identity is claimed unless signing is separately added and validated.

## GitHub publication workflow

Run this section when ready to exercise publication to the configured public repository. These checks create or update real GitHub source and releases; [GITHUB.md](GITHUB.md) describes the commands and recovery behavior.

- [ ] The normal launcher works when double-clicked, identifies `resrge/Uninstallr` as the public destination, and reports the final build/publication result. `--no-pause` preserves a nonzero status for a failed stage.
- [ ] The active GitHub CLI account must be `resrge`. An incorrect account, unrelated remote, existing private target, or rejected normal push stops the workflow without changing visibility or force-pushing. A failed build never reaches publication.
- [ ] A successful default build records its source and artifact hashes, commits and pushes the intended source, and publishes the exact matching tag and three verified assets. The release stays a draft until all uploads are verified; alpha/beta versions are prereleases.
- [ ] After an interrupted push or upload, `--publish-only` resumes the unchanged completed default build without recompiling. Changed source, configuration, or assets fail receipt verification. A local-only build does not provide a publication receipt.
- [ ] `--publish-only` performs no migration or version synchronization. Replacing a completed build's source with the Rust port requires a fresh build; it cannot reuse the earlier source/artifact receipt.
- [ ] A published version is not overwritten. Increasing the package version with `npm.cmd version <next-version> --no-git-tag-version` and rebuilding creates a new matching tag and release while preserving earlier releases and Git history.

## GitHub checks, download, and update installation

- [ ] Configure the intended public test repository before building. Inspect `resources/update-config.json` and confirm the running update panel names the same repository and resolved channel.
- [ ] A build without a configured repository remains usable and reports updates unavailable. Source, demo, and browser-preview runs perform no GitHub update requests.
- [ ] A configured packaged app attempts an automatic check after about ten seconds and on the six-hour schedule while open. A busy queue or confirmation skips the scheduled attempt.
- [ ] Turning automatic checking off persists across restart and cancels an active update request. A manual check still works while idle.
- [ ] Stable channel ignores both prerelease tags and GitHub prerelease flags. Preview channel accepts a valid newer prerelease; equal, older, malformed, and draft versions are ignored.
- [ ] A valid newer release downloads the exact `Uninstallr-<version>-Setup-x64.exe` automatically and displays progress followed by **Restart to update**. No installation begins from download completion alone.
- [ ] Missing, duplicate, incorrectly named, incomplete, or oversized installer assets produce readable errors without launching a file.
- [ ] A valid GitHub SHA-256 digest or matching `latest.json` is required. A malformed manifest, wrong platform/version/size, missing checksum, or disagreement between digest and manifest fails safely.
- [ ] Interrupted, truncated, wrong-size, wrong-checksum, or non-EXE downloads never become ready. Temporary partial files are cleaned up, and a later valid retry succeeds.
- [ ] Reusing a cached installer verifies it again. Altering the cached EXE after download causes **Restart to update** to reject it before process launch.
- [ ] Offline, timeout, missing repository, API rate limit, or unexpected redirect errors leave the current app usable and do not upload inventory or history.
- [ ] A scan, native confirmation, or uninstall queue blocks **Restart to update**, including repeated or concurrent IPC requests. No vendor uninstaller is interrupted.
- [ ] In a successful update, Setup captures the original Electron process, waits for it and all helper-marker handles to close, applies the new version, and relaunches once. No UAC prompt or automatic reboot occurs.
- [ ] A custom install directory is preserved through `/DIR`. Updating a portable package installs in its current directory and creates the per-user uninstall entry there.
- [ ] Settings, live/demo histories, and unrelated files survive a successful update. The new process reports the new app and helper versions.
- [ ] A malformed PID, wrong executable identity, conflicting install directory, or inaccessible original process fails safely. A process that remains alive past the sixty-second wait is not force-killed.
- [ ] Test the race where the old app exits before Setup captures its process, and test a second helper that remains alive. Setup must not start copying while the lifetime marker remains present.
- [ ] Simulate an installer failure after the old app exits. Inspect the local `updates\install.log`, verify that the failure is visible there, and document recovery before shipping. A spawned installer alone is not proof of a completed update.

## Discovery

| Case | Expected observation |
| --- | --- |
| HKCU installed 64-bit test app | Current-user scope and stable identity |
| HKLM installed 32-bit and 64-bit test apps | Both registry views covered without duplicate MSI plans |
| Mirrored HKCU views with identical data | One stable record; identity still records the selected registry view |
| Same MSI product code in distinct installed contexts | Review refused with `AMBIGUOUS_PRODUCT`, including a single selected context |
| Inaccessible view/key or a value that changes while read | Partial/error status is visible; no guessed identity or false absence |
| Missing registry key after review versus access-denied key | Missing exact entry is skipped; an unreadable entry fails revalidation |
| Unicode registry text, invalid UTF-16, embedded NUL, or oversized values | Valid Unicode round-trips; unreadable values and unsafe raw commands are rejected conservatively |
| Unknown or invalid EstimatedSize | Unknown size, no invented zero-byte saving |
| Current-user Store application | Exact package identity, correct current-user scope |
| Framework, resource package, or non-removable Store package | Not selectable for ordinary uninstall |
| Missing WinGet | Native inventory still works; WinGet reports unavailable |
| WinGet exposed through an App Execution Alias reparse point | Alias is recognized and fingerprinted without choosing another executable |
| WinGet source terms not previously accepted | Reports unavailable/action needed without accepting terms silently |
| Offline or failing WinGet source | Native inventory remains usable; timeout/error stays visible |
| Non-English Windows locale | WinGet JSON handling does not rely on table headings or column widths |
| Same app visible in WinGet and Win32 | Alternate view is explained; cross-source batch is rejected |
| Uninstallr's own Win32 display name or stable Inno key | Protected; reason tells the user to close Uninstallr and use Windows Settings |
| WinGet ID `Uninstallr` or ending in `.Uninstallr` | Protected in inventory and command validation; similar unrelated names remain selectable |

## Review and queue

- [ ] A selection contains only enabled records; protected records cannot be forced through IPC.
- [ ] An invented app ID, a command in place of an ID, duplicate selected IDs, or a stale plan is rejected.
- [ ] Review shows the app, scope, actual planned command, and applicable warnings before execution.
- [ ] Cancel at the native confirmation dialog runs no uninstall and changes no installed application.
- [ ] Changing the registered uninstall command after review causes execution to refuse the changed identity.
- [ ] Replacing a vendor EXE at the same path, changing its file identity/content, making it unreadable, or exceeding the fingerprint size limit prevents launch from the reviewed plan.
- [ ] A completed, cancelled, failed, skipped, or stale item cannot be replayed with the same plan, including after a helper or renderer error.
- [ ] Inventory refresh invalidates every earlier review. At the exact ten-minute boundary, an unstarted item is rejected; an installer already running is allowed to finish, but the next item cannot start from that expired plan.
- [ ] A queue runs one installer at a time. A double click does not start a second queue.
- [ ] Stop after current prevents the next item without terminating the running vendor installer.
- [ ] Cancelling a vendor installer stops remaining items and is recorded accurately.
- [ ] An installer launch or nonzero exit failure stops remaining items.
- [ ] Closing the window during an active operation does not silently terminate the running installer or start additional work.

## Installer cases

| Test | Expected result |
| --- | --- |
| Disposable MSI, ordinary interactive mode | Product-code removal with reboot suppression; observed result matches verification |
| Disposable MSI with a reboot-required result | Reboot requirement recorded; the application does not initiate a reboot |
| MSI fails or user cancels | Failure/cancellation reported; queue stops |
| Quoted, absolute vendor EXE path with spaces | The intended executable is invoked directly with the reviewed arguments |
| Vendor argument tail containing quotes, spaces, or shell-looking text | Exact original arguments reach the intended EXE; no command shell runs |
| Console vendor uninstaller that prompts or writes to stdout | Its own console is usable and its output cannot corrupt the helper JSONL stream |
| Ambiguous unquoted path, relative executable, script host, or missing EXE | Blocked; no fallback to a shell |
| EXE requires elevation through its own manifest | Error `740` leads to one UAC request for the reviewed EXE; consent launches it, denial records cancellation and stops the queue |
| Vendor EXE exits before its child has finished | Ambiguous completion is reported; next item does not start as if removal were verified |
| Current-user Store application | Exact package is removed only for the signed-in user |
| Exact WinGet ID | The intended package is targeted; ambiguous matches fail instead of selecting another application |
| Application remains registered after exit code 0 | Report says completion is unverified, not confirmed removed |

## Vendor UAC consent and observation

Use a disposable vendor-uninstaller fixture that can require elevation, record the received arguments, and return controlled results. Also repeat the original Canon IJ Scan Utility case on a recoverable Windows installation if it is available. Record actual observations separately; these expectations do not establish that the Canon uninstall or any UAC prompt has been exercised.

- [ ] Review displays the UAC warning before the native uninstall confirmation. Opening inventory, selecting an app, and creating/cancelling a review never requests administrator permission.
- [ ] A vendor EXE that runs without elevation launches normally with no added UAC request. A direct-launch error other than `740` fails without trying `runas`.
- [ ] A reviewed EXE with an elevation-required manifest first returns `740`, then receives exactly one `runas` request. The prompt identifies the intended vendor executable; no elevated Electron window, helper session, or command shell is started.
- [ ] As an administrator using a normal, unelevated desktop session, approve the real UAC consent prompt. The uninstaller runs, Uninstallr waits for its process, and the reported result matches its exit code and refreshed installation identity. The former alpha.2 `ELEVATION_REQUIRED` message is no longer the outcome for this supported case.
- [ ] As a standard user, supply a different administrator's credentials at the real UAC prompt. The vendor process gets the approved privilege context; Electron and its helper retain the original user's context. Inventory, current-user Store packages, settings, and Activity still belong to the original user.
- [ ] Decline or dismiss the UAC request. Activity reports **Cancelled**, exit code `1223`, and the permission-declined explanation. The vendor process did not start, the reviewed item cannot be replayed, and no next batch item or second permission request begins automatically. A later retry needs a new review and native confirmation.
- [ ] While the UAC prompt or approved vendor process is active, the queue remains busy. **Stop after current** prevents another item without cancelling or killing the current vendor process; **Restart to update** is unavailable.
- [ ] Test quoted absolute executable paths containing spaces, non-ASCII characters, and Unicode whitespace. The intended EXE receives the original argument tail, including quotes, literal environment-variable text, and shell-looking characters. No second expansion, trimming, truncation, or interpreter changes the parameters.
- [ ] After approval, a self-removing vendor uninstaller can remove its own executable and directory. The helper's temporary write/delete-denying executable handle is released after the launch API returns and before the process wait.
- [ ] A long-running approved uninstaller continues beyond the review's expiry without a timeout kill. Its return code is observed once; an expired review cannot start the next item. Codes `3010`/`1641` retain reboot reporting, and installer cancellation retains its explanatory details.
- [ ] With an instrumented disposable fixture, exercise a launch that supplies no observable process handle and a wait/exit observation error. Both stop the queue with an uncertain failure, make no removal claim, and trigger no retry; the possible vendor process is not forcibly terminated.
- [ ] Repeated approval, denial, launch failure, and observation failure release owned process, thread, file, and COM resources. Vendor dialogs/console output do not corrupt helper JSONL replies.
- [ ] MSI still manages its own Windows Installer prompts. Current-user Appx and optional WinGet operations retain their existing launch behavior; neither is routed through this vendor EXE fallback.
- [ ] Installing or updating Uninstallr itself still uses the per-user Inno path without a UAC prompt. No whole-application administrator workaround is needed for the supported vendor case.

## Leftovers and local reports

- [ ] A selected app's remaining candidate path appears with the reason and ownership caveat.
- [ ] Windows, Program Files itself, profile roots, shared publisher roots, drive roots, and UNC roots are not proposed for deletion.
- [ ] Junctions, symlinks, and other reparse points do not lead into unrelated directories.
- [ ] The leftover operation makes no deletions or registry writes, even when paths look disposable.
- [ ] Missing folders, access errors, malformed registry locations, and unusual Unicode names fail conservatively.
- [ ] Inventory, activity, and leftover export each save the displayed kind through a save dialog; cancelling creates no report.
- [ ] Exported size values remain estimates. No report claims measured reclaimed bytes.
- [ ] Demo entries and simulated results never appear in the live history.

## Renderer and process boundary

- [ ] App names, publishers, and paths containing HTML or script-like strings render as text.
- [ ] Renderer navigation and new external windows are blocked; no remote content is loaded.
- [ ] IPC accepts only known methods and validated arguments from the application window.
- [ ] A browser preview cannot access machine operations and prominently identifies its sample data.
- [ ] Helper crashes, malformed replies, and lost pipes disable affected live actions with a readable error.
- [ ] Native helper JSONL tests cover malformed JSON, invalid UTF-8, Unicode IDs, and a final frame without a newline. A request over 65,536 bytes receives one size-limit error and exits `2`; a trailing fragment is never executed.
- [ ] The Windows helper holds `Local\Uninstallr.DesktopRunning` during live and demo sessions. Multiple helpers can hold it; the marker disappears after the final handle closes.
- [ ] A mutex creation failure stops helper startup visibly. No unmarked live backend continues, and no source/demo fallback hides the error.
- [ ] Normal EOF, a protocol I/O error, or an oversized request closes the Rust lifetime handle. `--version` exits without opening a service-session marker. Test with more than one live helper so one exit does not remove another helper's marker.
- [ ] Repeated registry scans, fingerprint failures, cancelled/failed launches, and temporary-output captures do not leak registry, file, process, thread, or mutex handles. Verify successful and error paths on Windows; source typechecking alone cannot establish handle behavior.
- [ ] GitHub HTTP requests originate in main; renderer requests, alternate update URLs, arbitrary executable paths, and arbitrary installer arguments cannot be injected through the preload API.
- [ ] Electron and the helper run as the signed-in user even after a vendor UAC request. Only the reviewed vendor EXE can use that request; no startup task, service, whole-application administrator relaunch, or firewall rule is installed.

Record actual evidence and failures in a separate validation report before calling this a tested Windows release. A successful demo run and passing unit tests are useful development evidence, but do not complete this checklist.
