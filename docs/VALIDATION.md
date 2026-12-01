# Alpha 1 validation record

**Updated November 30, 2026. Target: native Windows 11 x64. Development host: Linux x64.**

This records checks actually performed while preparing the source project, including the Inno Setup builder, GitHub updater, packaging metadata repair, and automatic publishing workflow. It does not certify Windows discovery, real removals, or a compiled Windows installer.

## Automated tests

`npm test` passed:

- **89 Node tests/subtests**, covering validated renderer arguments, trusted sender/frame checks, sequential execution, cancellation/failure/ambiguous-result stops, reboot stops, stop-after-current behavior, mismatched result identities, state-file failure handling, preference migration/preservation, and the actual Node client talking to the Python helper in demo mode. This includes **10 update-core tests**, **37 updater service tests/subtests**, **3 packaging metadata tests**, and **23 GitHub publishing tests**.
- **45 Python tests**, covering expiring and single-use plans, stale installations, unknown/protected IDs, mixed-source rejection, confirmation of removal, JSONL behavior, MSI identity handling, command preservation, remote/ambiguous/script-host rejection, Appx identity rules, WinGet source validation, bounded leftover paths, helper lifetime markers, exact self-uninstall protection, and canonical source/frozen version handling.

No test invoked an actual installed application's uninstaller.

The updater service tests use synthetic release responses and synthetic `MZ` bytes. They verify download/hash/size/manifest validation, permitted GitHub CDN redirects, rejected external redirects, cache reuse and repair, tampering before launch, no launch without an explicit install request, concurrent request protection, bounded metadata, body timeouts and cleanup, cancellation between requests, and manual checks while automatic checks are off. Installer launches are test callbacks; no executable is run by these tests.

## Dependency and startup checks

- Pinned npm dependencies installed successfully; `package-lock.json` is included.
- `npm audit` reported **0 known vulnerabilities** at the time checked. This is a point-in-time dependency report, not a claim that the application has no vulnerabilities.
- Environment diagnostics found Node 24.22.3, Electron 45.5.0, and Python 3.12.14.
- Main-process and renderer JavaScript syntax checks passed.
- The installed Packager exposes the expected `packager` API. Its resource-copy behavior was checked against the intended `resources/helper` layout.
- The Windows build script refused to build on Linux, as intended.
- The update repository configuration command was exercised against a temporary project: valid input was written and malformed input was refused without rewriting the file. The delivered project is now configured for the user's requested `resrge/Uninstallr` repository and the `auto` channel.
- `package.json` and the dependency lock agree on the project version. Version tests confirmed that source helpers pick up a changed package version and generated frozen metadata is replaced after a version bump.
- The `.cmd`, PowerShell, and Inno files were reviewed statically. This is not a PowerShell parse/execute test or an Inno compile test.

## Inno Setup 7 compatibility revision

The installer and builder were revised against the official Inno 7 documentation and the stable 7.0.0/7.1.1 compiler/setup source definitions:

- The minimum compiler requirement now matches the Inno 7 handle and unsigned-number APIs used by the script.
- `SetupArchitecture=x64` explicitly selects a native x64 Setup executable. This is separate from the existing x64 installation mode and target-OS restrictions.
- Windows API declarations use pointer-sized `HANDLE` values with fixed-width `DWORD` and `BOOL` parameters. PID parsing validates the full DWORD range without signed truncation.
- Compiler discovery includes both official Inno 7 edition names, including the per-user ` (32-bit)` suffix, all PATH matches, native Program Files discovery from a 32-bit host, and both registry views.
- Missing/zero file-version metadata has a bounded compiler-response fallback. Its accepted exact-version and legacy-banner responses were checked against the official 7.0.0 and 7.1.1 ISCC source. The Windows subprocess implementation was reviewed statically, not executed on this host.
- The command-line defines retain the `/D` spelling supported by both Inno 7.0 and 7.1.
- A focused comparison against the prior source archive confirmed that the application identity, update asset names, per-user installation policy, and main-process update handoff remain compatible. Application and Python source were not changed for this installer revision.
- The existing regression suite passed again: **63 Node tests/subtests and 45 Python tests**.

These are source, contract, and regression checks. No Windows PowerShell process, ISCC compiler, generated Windows Setup executable, or real update installation was run here. See [INNO7.md](INNO7.md) for the revised build instructions and [WINDOWS-VALIDATION.md](WINDOWS-VALIDATION.md) for the checks to perform on Windows.

## Reported Windows build failure and packaging repair

The user's Windows build screenshot showed that PyInstaller completed the helper successfully. Electron packaging then stopped with a missing `author` error before reaching Inno compilation. The accompanying unconfigured-GitHub message was a warning, not the failing check.

The installed Electron Packager 20.2.0 metadata resolver reproduced the reported failure on this host. The build supplied the other required metadata but omitted `win32metadata.CompanyName`, causing Packager to look for `package.json` author information. The corrected package has `author: "resrge"`; the production build options also supply CompanyName explicitly, with `Uninstallr` as a fallback for older or blank author configurations.

Three focused regression tests invoke the installed Packager's actual resolver using the production options. They cover the current manifest, missing/blank author fallback, and npm string/object author names with contact details removed. These tests passed without downloading or building Windows executables. No dependency upgrade or Python rewrite was needed.

## Automatic GitHub publishing revision

`build-installer.cmd` now supplies the requested `resrge/Uninstallr` destination to a PowerShell coordinator. It performs GitHub preflight, runs the existing build-only script as a child process, records the successful build, and then invokes publication. Static review checked native argument passing, child exit-code propagation, and the separate `--local-only` and `--publish-only` paths.

The publisher binds its saved build receipt to the source and the installer, checksum, and update manifest. It uses the active GitHub CLI account, creates the public repository only after the build succeeds, preserves Git history, pushes the current branch and matching tag without force, and publishes only after verifying the assets in a draft release. `--publish-only` requires an unchanged completed default build; it cannot publish arbitrary stale outputs from a failed build.

All **23 publication tests passed** using real temporary Git repositories, commits, tags, and atomic pushes to local bare repositories. GitHub responses and release operations were simulated. Coverage includes the successful workflow, account and destination mismatches, private repositories, missing or changed build receipts, source/artifact changes, malformed installer metadata, interrupted uploads, conflicting draft assets, published-version preservation, a lost final publication response, existing tag conflicts, parent repository protection, and non-fast-forward push rejection. Exact matching published builds can be verified on retry without modifying the release.

The full regression suite then passed: **89 Node tests/subtests and 45 Python tests**, with no failures. No GitHub repository, tag, or release was created remotely during development. A real Windows build and authenticated GitHub publication remain to be run on the user's machine.

## Integrated desktop demo

The real Electron renderer/preload/main process and the real Python helper were exercised together in headless Linux using sample data. The checks covered:

- Demo handshake and inventory.
- Renderer sandbox and context isolation enabled, with Node integration disabled.
- No `require` function exposed to the renderer.
- Rejection of a renderer-provided command field.
- Cancelling the final confirmation starts no uninstall queue.
- Approving the demo confirmation starts the expected two-item queue.
- Ordered queue events, simulated removals, and local activity records.
- Disabled update state and manual-check behavior in demo mode.
- Update preference changes through the real preload/main IPC, including settings persistence and rejection of a renderer-provided update URL.
- Update installation and preference changes are refused while the demo batch is active.

Two environment-dependent pieces were replaced **only inside the temporary integration harness**: the single-instance lock, because the host disallows the Unix socket it needs, and native dialog responses, so both cancel and confirm branches could be checked. The first demo execution request was also held briefly and then passed to the real helper, allowing the active-batch update guards to be observed deterministically. The delivered application's lock, confirmation, and helper timing were not altered for these checks. Native Windows dialogs and process singleton behavior remain unverified on Windows.

## Interface checks

The interface was rendered with Electron's headless/offscreen path. Screens were inspected at **1450 × 1000** and **1100 × 740**, including the application list and uninstall review dialog. Text size and contrast were improved after visual inspection, and an unnecessary tab scrollbar was corrected.

Interaction checks passed for:

- Explicit sample-data banner and protected-entry state.
- Search and no-results display.
- Selection and helper-style command review.
- Simulated uninstall queue and activity result.
- Session-only leftover inspection.
- Optional WinGet inventory and mixed-source selection refusal.
- Compact layout without horizontal page overflow.
- An unsaved result remains visible in Activity when a simulated history-write failure is followed by an empty saved-history response; the error banner and unsaved badge remain visible.
- The update Settings card and status banner were exercised with a mock update bridge, including download progress, plain-text release notes, restart action, disabled sample state, and busy controls. The automatic-check switch remains usable during a pending check/download; a later cancellation event cannot be overwritten by a stale IPC response.

These checks used example inventory data. They do not establish how every long or unusual real Windows entry will render.

## Outstanding Windows work

The following were **not performed** in this environment:

- Reading a real Windows registry or Appx installation inventory.
- Invoking real MSI, vendor EXE, Appx, or WinGet uninstalls.
- UAC approval/denial and elevation-required behavior.
- Windows PowerShell execution of the setup/build scripts.
- PyInstaller's Windows helper build, its frozen `--version` gate, a Windows portable build, or launching the package on a clean Windows machine.
- Inno Setup compilation, fresh installation, uninstall, upgrade, process-handle waiting, or the real Windows lifetime mutex.
- End-to-end download and installation from a published GitHub release of Uninstallr. No repository or release was created or pushed during this work.
- Authenticode signing or release certification. Checksums provide download-integrity checks; this build pipeline does not supply publisher signing.

Use `docs/WINDOWS-VALIDATION.md` to record those results on a disposable Windows test machine before treating this alpha as a release for everyday uninstall work.
