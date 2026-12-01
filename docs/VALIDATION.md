# Alpha.3 UAC fix: validation record

**November 30, 2026. Target: native Windows 11 x64. Development host: Linux x64.**

This record covers **0.1.0-alpha.3**, which adds a Windows UAC launch path for reviewed vendor uninstallers. The reported Canon IJ Scan Utility failure came from the previous helper returning `ELEVATION_REQUIRED` after Windows refused a direct launch. The Canon uninstaller and a Windows desktop were not available in this environment, so this revision has automated policy tests and Windows-target compilation evidence, followed by a documented Windows runtime checklist.

## Completed alpha.3 verification

The final `npm test` run passed with **67 Rust tests and 110 Node tests**, with no failures or skipped tests. It compiled the actual development helper before testing the Node/Rust bridge.

| Check | Observed result |
| --- | --- |
| Rust unit tests | 30 passed |
| Rust reviewed-plan engine tests | 20 passed |
| Rust JSONL/process tests | 11 passed against the compiled executable |
| Rust version tests | 6 passed |
| Node tests/subtests | 110 passed, including the real Node/Rust bridge, queue, updater, packaging, migration, version synchronization, and GitHub publishing |
| Windows-target typecheck | `cargo check --manifest-path helper/Cargo.toml --locked --target x86_64-pc-windows-msvc --tests` passed without warnings after the final source changes |
| Version synchronization | npm package metadata, npm lockfile, helper Cargo package/lockfile, and Inno fallback versions identify alpha.3 |

The development toolchain remains Rust **1.100.1**, Cargo **1.100.1**, and Node **24.22.3**. The Windows-target check type-checks the native API code and Windows-only tests; it does not link or execute a Windows binary on this Linux host.

## New behavior and regression coverage

The production vendor-launch policy is shared with the portable test harness. Thirteen tests were added since alpha.2: ten launch-policy tests, two Windows-provider tests, and one reviewed-plan engine test. They cover:

- Trying the reviewed explicit EXE normally first, and requesting UAC exactly once only after Windows error **740**. Registry scope is a review hint, not a substitute for the actual Windows response.
- Preserving the reviewed executable and exact parameter tail, including quotes, repeated spaces, tabs, Unicode, and literal environment-variable text. The already-expanded command is not expanded again.
- Preserving quotes around paths containing Unicode whitespace, including nonbreaking spaces and U+2003. The regression passes an actual registry-derived command through the launch-policy boundary.
- Rejecting mismatched executable identities, unexpected arguments/environment overrides, unsupported command forms, control characters, and overlong UTF-16 command lines before launching. The elevated length calculation also allows for Shell's executable quoting, separator, and terminating NUL without truncating arguments.
- Returning UAC decline/cancellation **1223** with its specific explanation. The engine reports `cancelled`, consumes the reviewed plan, skips removal verification, and cannot expose leftovers as though removal succeeded. Existing queue cancellation tests confirm the batch stops.
- Preserving ordinary, cancelled, failed, and reboot-required exit codes for the existing result/verification rules.
- Stopping on a missing process handle or observation failure without launching again or reporting confirmed removal.

The Windows adapter uses `ShellExecuteExW` with the `runas` verb only for this fallback. It requests a process handle, initializes and balances COM, preserves Windows errors across cleanup, and waits for the observed vendor process without terminating it. A read-only image handle denies writes/deletion during the UAC call, and is released immediately after that call, before waiting for the uninstaller. This narrows the replacement opportunity during consent; it is not an atomic guarantee spanning the earlier review and launch.

Uninstallr's Electron process and Rust helper continue running with the current user's permissions. The installer remains per-user with `PrivilegesRequired=lowest`. Existing inventory, source/update configuration, Inno identity, versioned GitHub publication, and queue result contracts are retained.

## Runtime limits and next Windows checks

No automated test removed an installed application, displayed Windows UAC, changed a Windows registry, built an Inno installer, or published to a live GitHub repository. GitHub and updater tests continue using temporary local repositories and controlled responses. The actual Canon uninstall has not been run here.

Build and install alpha.3 before retrying the reported entry. Use [WINDOWS-VALIDATION.md](WINDOWS-VALIDATION.md) to exercise UAC approval and decline, alternate administrator credentials from a standard-user session, queue stopping, unchanged per-user inventory, the vendor's completion/result, executable paths containing spaces/Unicode, and vendor self-removal. Building a new installer alone does not update an already installed copy of Uninstallr.

The earlier integrated Electron demo and Python/Rust comparison below were performed for alpha.2; they were not repeated for this launch-path change. The full Rust/Node suite and Windows-target check above were rerun for alpha.3.

### Windows API references

- [ShellExecuteExW](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/nf-shellapi-shellexecuteexw)
- [SHELLEXECUTEINFOW: runas, process handles, and execution flags](https://learn.microsoft.com/en-us/windows/win32/api/shellapi/ns-shellapi-shellexecuteinfow)
- [CoInitializeEx](https://learn.microsoft.com/en-us/windows/win32/api/combaseapi/nf-combaseapi-coinitializeex)
- [CoUninitialize](https://learn.microsoft.com/en-us/windows/win32/api/combaseapi/nf-combaseapi-couninitialize)

## Earlier alpha.2 migration evidence

**November 30, 2026. Target: native Windows 11 x64. Development host: Linux x64.**

The user reported the preceding Python-based build and publication workflow working before this migration. This record covers the new Rust source revision, **0.1.0-alpha.2**. It distinguishes tests executed here from Windows operations that need to be run with the new installer.

### Completed automated verification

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

### Rust behavior covered

The port preserves the five existing JSONL methods and stable application identities. Tests cover:

- Invalid IDs/fields, duplicate selections, unknown methods, malformed UTF-8/JSON, bounded input, oversized request exit behavior, and clean protocol stdout.
- Protected entries and self-uninstall prevention, mixed WinGet/native selection rejection, and duplicate or ambiguous MSI identities.
- Ten-minute review expiry, exact expiry boundaries, refresh invalidation, one-shot execution, failed attempts remaining consumed, and a running operation being allowed to finish after its review expires.
- Revalidation of installation and command fingerprints before execution, including changed executable contents and fingerprint-read failures.
- Confirmation of removal versus completed-but-unverified results, cancellation, failure, reboot-required reporting, and preservation of the sequential queue contract.
- Exact MSI GUIDs, conservative local EXE path handling, preserved vendor argument tails, script-host and ambiguous/remote path rejection, Unicode handling, Store package identities, WinGet JSON source validation, and protected/shared leftover paths.
- Canonical version validation at build time and runtime, including root/Cargo mismatch rejection and `--version` output.

Windows APIs, Windows-only test code, and native process/registry types were checked for the x64 MSVC target. This is a compile/type check, **not** a Windows link or runtime test. The actual registry views, Windows process creation, mutex objects, Appx commands, WinGet invocation, and file metadata behavior still need execution on Windows.

### Comparison with the Python helper

A separate QA harness ran the preserved alpha.1 Python helper and the new Rust helper in explicit demo mode. **Eleven sequential request/response pairs matched** after excluding only the expected release version difference, independently generated plan IDs, and timestamps.

The comparison included complete inventory fields and ordering, source statuses, protected/mixed/unknown selection errors, leftovers before removal, reviewed command previews and warnings, execution results, consumed-plan rejection, leftovers after removal, and refreshed inventory. Each execute request used the token returned by its own helper. Both processes exited successfully with empty stderr.

The Python baseline and this comparison harness stay outside the distributed project. Python is not required by the new build, runtime, or test suite.

### Integrated Electron and Rust demo

The actual Electron renderer, preload, main process, and compiled Rust helper were exercised together in headless Linux. The test confirmed:

- App version `0.1.0-alpha.2`, demo mode, a ready Rust helper, and inventory display.
- Renderer configuration with context isolation and sandbox enabled, Node integration disabled, and no renderer `require` function.
- Rejection of injected command fields and alternate update URLs through the actual IPC boundary.
- Cancellation of the final confirmation without starting a queue or adding activity.
- Confirmation and completion of a two-item demo queue, ordered queue events, and two separate demo history records.
- Disabled update checks in source/demo mode, update preference persistence, and refusal to install an update or alter update preferences while a queue was active.
- Settings/About rendering with the new Rust helper description.

The temporary harness supplied native-dialog responses, bypassed the Unix singleton socket that this host disallows, and briefly gated the first execute request before forwarding it to the real helper. Electron ran with the host-required `--no-sandbox` switch; the checks establish the app's renderer settings and IPC behavior, not OS sandbox enforcement on this host. None of these harness substitutions was added to the delivered product.

### Build, migration, and publication checks

The Rust build uses `Cargo.lock` with `--locked`, checks the pinned compiler, selects `x86_64-pc-windows-msvc` for Windows, and forces static CRT flags only in build subprocesses. Windows preflight is implemented to compile a tiny executable and report a missing linker or SDK before the application build; that probe itself was not run on this Linux host.

The compiled helper's reported version must match `package.json`. The npm version hook synchronizes only the helper package entries in Cargo metadata and preserves dependency pins. Tests cover LF/CRLF files, idempotence, check-only mode, invalid versions, absent lockfiles, and ambiguous package entries without partial validation writes.

The source-overlay migration moves only 15 named obsolete Python source/build/test files into a unique ignored backup directory. Tests confirmed byte-for-byte preservation of edits, untouched Git metadata/Rust/unrelated files, idempotence, preservation of prior backups, and refusal of redirected or unexpected source/backup paths. Migration and version synchronization occur before publisher preparation; `--publish-only` leaves source and build receipts unchanged.

The publisher rejects tracked Cargo target output, and a regression test verified this using a real Git index. The earlier Packager author metadata repair and actual-remote-tag release verification remain in place and pass their regression tests.

The helper release-resource validator binds the executable, source, toolchain/config, lockfile, notices, and license assets together. Packager's application allowlist excludes development source, Cargo targets, build scripts, and migration backups. Installed applications ignore the development helper override. Third-party notices cover the locked crates and the pinned standard-library distribution.

### Installer compatibility and remaining Windows execution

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

### References for build and installer behavior

- [Rust 1.100.1 release](https://blog.rust-lang.org/2026/11/27/Rust-1.100.1/)
- [Rust MSVC prerequisites](https://rust-lang.github.io/rustup/installation/windows-msvc.html)
- [Inno Setup event functions and successful-install stages](https://jrsoftware.org/inno-setup/documentation/topic_scriptevents.htm)
- [Inno Setup DelTree and reparse points](https://jrsoftware.org/inno-setup/documentation/topic_isxfunc_deltree.htm)
