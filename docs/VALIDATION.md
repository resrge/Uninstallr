# Alpha 2 Rust migration: validation record

**November 30, 2026. Target: native Windows 11 x64. Development host: Linux x64.**

The user reported the preceding Python-based build and publication workflow working before this migration. This record covers the new Rust source revision, **0.1.0-alpha.2**. It distinguishes tests executed here from Windows operations that need to be run with the new installer.

## Completed automated verification

The final `npm test` run passed with **54 Rust tests and 110 Node tests**, with no failures or skipped tests. It compiled the actual native development helper before the Node bridge tests.

| Check | Observed result |
| --- | --- |
| Rust unit tests | 18 passed, covering Windows-provider parsers/guards and portable lifetime behavior |
| Rust reviewed-plan engine tests | 19 passed |
| Rust JSONL/process tests | 11 passed against the compiled executable |
| Rust version tests | 6 passed |
| Node tests/subtests | 110 passed, including the real Node/Rust bridge, queue, updater, packaging, migration, version synchronization, and GitHub publishing |
| Windows-target typecheck | `cargo check --manifest-path helper/Cargo.toml --locked --target x86_64-pc-windows-msvc --tests` passed without warnings |
| Environment diagnostics | `npm run doctor` passed for the Linux demo environment and reported the Rust helper version as `0.1.0-alpha.2` |

The development toolchain was Rust **1.100.1**, Cargo **1.100.1**, Node **24.22.3**, and Electron **45.5.0**. Exact npm and Cargo lockfiles are included. Rust sources were formatted with the matching official rustfmt component.

No automated test uninstalled an installed application, changed a Windows registry, or wrote to a live GitHub repository. GitHub publication tests use real temporary local Git repositories and simulated GitHub responses/assets. Updater tests use controlled release metadata and synthetic executable bytes; they do not run an installer.

## Rust behavior covered

The port preserves the five existing JSONL methods and stable application identities. Tests cover:

- Invalid IDs/fields, duplicate selections, unknown methods, malformed UTF-8/JSON, bounded input, oversized request exit behavior, and clean protocol stdout.
- Protected entries and self-uninstall prevention, mixed WinGet/native selection rejection, and duplicate or ambiguous MSI identities.
- Ten-minute review expiry, exact expiry boundaries, refresh invalidation, one-shot execution, failed attempts remaining consumed, and a running operation being allowed to finish after its review expires.
- Revalidation of installation and command fingerprints before execution, including changed executable contents and fingerprint-read failures.
- Confirmation of removal versus completed-but-unverified results, cancellation, failure, reboot-required reporting, and preservation of the sequential queue contract.
- Exact MSI GUIDs, conservative local EXE path handling, preserved vendor argument tails, script-host and ambiguous/remote path rejection, Unicode handling, Store package identities, WinGet JSON source validation, and protected/shared leftover paths.
- Canonical version validation at build time and runtime, including root/Cargo mismatch rejection and `--version` output.

Windows APIs, Windows-only test code, and native process/registry types were checked for the x64 MSVC target. This is a compile/type check, **not** a Windows link or runtime test. The actual registry views, Windows process creation, mutex objects, Appx commands, WinGet invocation, and file metadata behavior still need execution on Windows.

## Comparison with the Python helper

A separate QA harness ran the preserved alpha.1 Python helper and the new Rust helper in explicit demo mode. **Eleven sequential request/response pairs matched** after excluding only the expected release version difference, independently generated plan IDs, and timestamps.

The comparison included complete inventory fields and ordering, source statuses, protected/mixed/unknown selection errors, leftovers before removal, reviewed command previews and warnings, execution results, consumed-plan rejection, leftovers after removal, and refreshed inventory. Each execute request used the token returned by its own helper. Both processes exited successfully with empty stderr.

The Python baseline and this comparison harness stay outside the distributed project. Python is not required by the new build, runtime, or test suite.

## Integrated Electron and Rust demo

The actual Electron renderer, preload, main process, and compiled Rust helper were exercised together in headless Linux. The test confirmed:

- App version `0.1.0-alpha.2`, demo mode, a ready Rust helper, and inventory display.
- Renderer configuration with context isolation and sandbox enabled, Node integration disabled, and no renderer `require` function.
- Rejection of injected command fields and alternate update URLs through the actual IPC boundary.
- Cancellation of the final confirmation without starting a queue or adding activity.
- Confirmation and completion of a two-item demo queue, ordered queue events, and two separate demo history records.
- Disabled update checks in source/demo mode, update preference persistence, and refusal to install an update or alter update preferences while a queue was active.
- Settings/About rendering with the new Rust helper description.

The temporary harness supplied native-dialog responses, bypassed the Unix singleton socket that this host disallows, and briefly gated the first execute request before forwarding it to the real helper. Electron ran with the host-required `--no-sandbox` switch; the checks establish the app's renderer settings and IPC behavior, not OS sandbox enforcement on this host. None of these harness substitutions was added to the delivered product.

## Build, migration, and publication checks

The Rust build uses `Cargo.lock` with `--locked`, checks the pinned compiler, selects `x86_64-pc-windows-msvc` for Windows, and forces static CRT flags only in build subprocesses. Windows preflight is implemented to compile a tiny executable and report a missing linker or SDK before the application build; that probe itself was not run on this Linux host.

The compiled helper's reported version must match `package.json`. The npm version hook synchronizes only the helper package entries in Cargo metadata and preserves dependency pins. Tests cover LF/CRLF files, idempotence, check-only mode, invalid versions, absent lockfiles, and ambiguous package entries without partial validation writes.

The source-overlay migration moves only 15 named obsolete Python source/build/test files into a unique ignored backup directory. Tests confirmed byte-for-byte preservation of edits, untouched Git metadata/Rust/unrelated files, idempotence, preservation of prior backups, and refusal of redirected or unexpected source/backup paths. Migration and version synchronization occur before publisher preparation; `--publish-only` leaves source and build receipts unchanged.

The publisher rejects tracked Cargo target output, and a regression test verified this using a real Git index. The earlier Packager author metadata repair and actual-remote-tag release verification remain in place and pass their regression tests.

The helper release-resource validator binds the executable, source, toolchain/config, lockfile, notices, and license assets together. Packager's application allowlist excludes development source, Cargo targets, build scripts, and migration backups. Installed applications ignore the development helper override. Third-party notices cover the locked crates and the pinned standard-library distribution.

## Installer compatibility and remaining Windows execution

The Inno Setup 7 script retains the stable AppId, per-user installation policy, x64 architecture, source/update configuration layout, helper filename, original-process wait, and lifetime mutex. It no longer requires a Python `_internal` directory. After a successful installation reaches `ssDone`, it attempts to remove only the old app-owned `resources/helper/_internal` directory. A failed or cancelled install does not run this cleanup; failure to remove obsolete files is logged without failing the completed Rust installation. Inno's `DelTree` does not recursively follow reparse-point targets.

The following were **not executed here for the Rust revision**:

- Windows PowerShell build/setup scripts or the `.cmd` launcher.
- Native Windows compilation/linking of the release helper, static-CRT runtime verification, or a Windows portable package.
- Real registry/Appx/WinGet inventory or any real software removal.
- Windows UAC/permission behavior, shared lifetime mutex behavior, or Windows vendor process execution.
- Inno compilation, fresh installation, alpha.1-to-alpha.2 upgrade, rollback, legacy-runtime cleanup, relaunch, or uninstall.
- Live GitHub source/release publication or an installed application's end-to-end update from GitHub.
- Authenticode signing; the pipeline remains unsigned.

Use [WINDOWS-VALIDATION.md](WINDOWS-VALIDATION.md) for the corresponding runtime checks. The working prior release and the successful Linux/cross-target checks are useful evidence, but they do not substitute for exercising this new native helper on Windows.

## References for build and installer behavior

- [Rust 1.100.1 release](https://blog.rust-lang.org/2026/11/27/Rust-1.100.1/)
- [Rust MSVC prerequisites](https://rust-lang.github.io/rustup/installation/windows-msvc.html)
- [Inno Setup event functions and successful-install stages](https://jrsoftware.org/inno-setup/documentation/topic_scriptevents.htm)
- [Inno Setup DelTree and reparse points](https://jrsoftware.org/inno-setup/documentation/topic_isxfunc_deltree.htm)
