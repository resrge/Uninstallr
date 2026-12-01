# Windows validation before a usable release

This checklist is for a disposable native Windows 11 x64 VM with a recoverable snapshot. It is not a record of passed Windows tests. The development environment used to prepare this project was Linux; simulated tests cannot validate Windows registry views, Appx deployment, vendor installers, UAC, the packaged Windows executable, or the actual Inno install/update/uninstall lifecycle.

Keep the same signed-in user for inventory and uninstall tests. Capture Windows build, privilege level, Node/Python/Electron/WinGet/Inno versions, and the installed test application's version with every result. Use purpose-built test applications and disposable data. For update checks, use a public test repository you control and two distinct application versions; do not replace published production assets to simulate a failure.

Use `build-installer.cmd --local-only` for installer and application testing. The normal launcher, including double-clicking it, automatically pushes source and publishes to the public `resrge/Uninstallr` repository after a successful build. Use a separate checkout and local-only builds for another update-test repository. The publication checks below are separate from local packaging checks.

## Environment and packaging

- [ ] `npm.cmd run doctor` finds the intended Node.js, Electron runtime, Python, and helper source.
- [ ] The installer builder accepts Node.js 22.12+ x64, CPython 3.11–3.14 x64, and Inno Setup 7.0+; unsupported or missing tools stop the build before dependency installation.
- [ ] Development starts from a path containing spaces and a non-ASCII username.
- [ ] Python 3.11 and the chosen shipping interpreter both pass the helper test suite.
- [ ] `build-installer.cmd --local-only` reports its final result without performing GitHub account checks or publication; adding `--no-pause` returns the underlying success/failure status to a terminal.
- [ ] The builder creates or reuses an isolated project `.venv`, respects the selected interpreter, and does not install Python build packages globally. An incomplete existing environment is reported without replacing it.
- [ ] `build-installer.cmd --local-only --skip-dependencies` uses existing dependencies and still runs tests and packaging; missing dependencies or failed tests stop the build.
- [ ] Inno Setup 7 is discovered when only its x64 edition is installed, when only its x86 edition is installed per user under `Inno Setup 7 (32-bit)`, and when an older Inno 6 compiler appears first on PATH.
- [ ] An Inno compiler in a custom absolute path is found through `UNINSTALLR_ISCC`; a relative override is refused.
- [ ] Inno 6 alone is refused during preflight. Record the selected ISCC version/path printed by the builder.
- [ ] For an ISCC build without numeric file-version metadata, the fallback identifies a valid 7.1+ response or the known 7.0 legacy banner, and rejects unrelated errors or timeouts. A legacy result is labeled `7.x (exact version unavailable)`.
- [ ] Compile with Inno 7.0 and a current stable 7.x compiler where available. The output Setup executable itself is x64 with either compiler edition.
- [ ] Test `/UPDATEPID` with a valid running app, an exited process, zero, a negative number, leading zeroes, and a value above 4294967295; invalid identifiers never enter the wait/installation path.
- [ ] With PyInstaller 6.22.3 installed, `npm.cmd run build:helper` creates `build/resources/helper/uninstallr-helper.exe` and `_internal`. The frozen helper's `--version` agrees with `package.json`.
- [ ] `npm.cmd run build:win` creates the portable directory and ZIP, and includes the helper and `update-config.json` outside `app.asar`.
- [ ] `build-installer.cmd --local-only` produces the versioned Setup EXE, its `.exe.sha256` file, and `latest.json` under `dist/installer`. Independently compute the EXE SHA-256 and confirm that both generated metadata files match its version, filename, and size.
- [ ] Removing a required resource from a disposable package makes Inno compilation fail with a clear error; it does not produce a partial installer.
- [ ] Extract to a new directory, close developer terminals, and start the portable EXE on a machine with no Python or Node.js installation.
- [ ] The helper can complete `hello`, inventory, and a harmless demo sequence from the packaged app; no unwanted console window remains.
- [ ] Missing or quarantined helper files produce a clear error, with live actions disabled and no automatic sample inventory presented as real.

## Uninstallr's own installer lifecycle

- [ ] Run Setup as a normal signed-in user. It uses `%LOCALAPPDATA%\Programs\Uninstallr` by default and does not request administrator elevation.
- [ ] Start Menu launch/uninstall entries and the current user's Windows uninstall entry are correct. The optional desktop shortcut and launch-after-install checkbox begin unchecked.
- [ ] A custom install directory containing spaces works. A subsequent manual upgrade reuses it and retains shortcut choices under the stable AppId.
- [ ] Reinstalling or upgrading does not create duplicate Windows uninstall entries. The displayed version and application/helper versions agree.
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
| Unknown or invalid EstimatedSize | Unknown size, no invented zero-byte saving |
| Current-user Store application | Exact package identity, correct current-user scope |
| Framework, resource package, or non-removable Store package | Not selectable for ordinary uninstall |
| Missing WinGet | Native inventory still works; WinGet reports unavailable |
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
- [ ] A completed item cannot be replayed with the same plan, including after a helper or renderer error.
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
| Ambiguous unquoted path, relative executable, script host, or missing EXE | Blocked; no fallback to a shell |
| EXE requires elevation through its own manifest | Behavior observed and documented; denial/cancel is not treated as success |
| Vendor EXE exits before its child has finished | Ambiguous completion is reported; next item does not start as if removal were verified |
| Current-user Store application | Exact package is removed only for the signed-in user |
| Exact WinGet ID | The intended package is targeted; ambiguous matches fail instead of selecting another application |
| Application remains registered after exit code 0 | Report says completion is unverified, not confirmed removed |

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
- [ ] The Windows helper holds `Local\Uninstallr.DesktopRunning` during live and demo sessions. Multiple helpers can hold it; the marker disappears after the final handle closes.
- [ ] A mutex creation failure stops helper startup visibly. No unmarked live backend continues, and no source/demo fallback hides the error.
- [ ] GitHub HTTP requests originate in main; renderer requests, alternate update URLs, arbitrary executable paths, and arbitrary installer arguments cannot be injected through the preload API.
- [ ] The process runs as the signed-in user; no startup task, service, administrator relaunch, or firewall rule is installed.

Record actual evidence and failures in a separate validation report before calling this a tested Windows release. A successful demo run and passing unit tests are useful development evidence, but do not complete this checklist.
