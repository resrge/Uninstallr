# App updates

Uninstallr can check GitHub Releases for a newer version of **Uninstallr itself**, download its installer, and show **Restart to update**. This feature is available in configured, packaged Windows x64 builds, including the portable package. Source runs and demo mode do not contact update servers.

## Using the update controls

Open **Settings → App updates** to see the installed version, update source, channel, last check, and download state. Release notes are displayed as plain text.

**Check and download automatically** is on by default. The app attempts its first automatic check about ten seconds after startup and schedules another attempt every six hours. Automatic attempts run while the app is idle. A newer eligible version downloads in the background; installation waits for your click.

Turning the switch off cancels an active check or download and disables later automatic checks. An already verified download remains available. **Check for updates** still performs a manual check and download when automatic checks are off.

When the download is ready, **Restart to update** verifies the cached installer again and starts Inno Setup. The installer waits for the original Uninstallr process to exit, applies the update to the directory containing the current `Uninstallr.exe`, and relaunches the app after a successful installation. A portable package therefore receives an Inno-managed installation in its existing directory.

Restart is unavailable during an uninstall queue or another app operation. The main process also enforces this restriction. An update does not force-stop a running vendor uninstaller.

## Configured release repository

This source is configured for public releases from **`resrge/Uninstallr`**, with the `auto` update channel. The normal `build-installer.cmd` workflow builds the installer, creates the public repository if needed, pushes source, and publishes the matching release assets. It uses the existing GitHub CLI login for `resrge`; installed copies do not need that login.

To restore the default configuration after changing it:

```powershell
npm.cmd run configure:updates -- resrge Uninstallr
```

This configuration command writes `updates.owner`, `updates.repo`, and `updates.channel` in `package.json`. The command itself does not create or publish a repository. If those values are blank, the Windows packaging script can derive a GitHub repository from the project's `origin` remote; the automatic publisher requires the explicit configuration to match its destination.

For an existing GitHub remote, you can save that configuration explicitly:

```powershell
npm.cmd run configure:updates -- --from-origin
```

The updater reads public releases without a token. A separate public download repository is possible for private source, but it requires a different publication arrangement. The supplied automatic workflow targets the public `resrge/Uninstallr` source and release repository. Use `--local-only` for builds with another update destination; [the GitHub guide](GITHUB.md) explains the options.

## Release channels

The optional third configuration argument chooses `auto`, `stable`, or `preview`:

| Setting | Eligible releases |
| --- | --- |
| `auto` | Preview releases for a prerelease app version such as `0.1.0-alpha.3`; stable releases for a normal version such as `0.1.0` |
| `stable` | Published releases that have a stable version and are not marked as prereleases |
| `preview` | Published preview and stable releases |

For example, `npm.cmd run configure:updates -- resrge Uninstallr stable` pins the build to stable releases. All channels require a higher semantic version than the running app. Drafts, invalid version tags, and older versions are ignored.

## Publish each update

The supplied revision is already alpha.3 and adds vendor-uninstaller UAC support to the alpha.2 Rust port. Build that version directly if it has not been published. To publish a later update, choose a new version and run the Windows build launcher:

```powershell
npm.cmd version 0.1.0-alpha.4 --no-git-tag-version
.\build-installer.cmd
```

The launcher commits and pushes the source and publishes a GitHub Release tagged `v<version>`. It uploads all three matching files from `dist/installer` to a draft, verifies the uploaded assets, and publishes the draft only after that verification succeeds:

| Asset | Example |
| --- | --- |
| Installer | `Uninstallr-0.1.0-alpha.4-Setup-x64.exe` |
| Checksum | `Uninstallr-0.1.0-alpha.4-Setup-x64.exe.sha256` |
| Update metadata | `latest.json` |

Keep the generated filenames unchanged and use assets from the same build. Alpha, beta, and release-candidate versions are marked as prereleases automatically. Give each published update a new version and tag; the publisher does not replace a published version.

To test before publication, build with `.\build-installer.cmd --local-only` and test the installer and installed application. Run `.\build-installer.cmd` when ready to rebuild and publish. If a push or upload then fails after a successful default build, `.\build-installer.cmd --publish-only` retries publication using that build's saved receipt and unchanged files. Local-only builds do not create a publication receipt. The workflow and recovery details are in [GITHUB.md](GITHUB.md).

## Upgrading from the Python helper

Rust releases, beginning with alpha.2, keep the same installer AppId, application directory, helper filename, protocol, and local settings/history. Existing alpha.1 or alpha.2 installations on the preview/auto channel can receive a published alpha.3 through the normal GitHub updater. Setup waits for the old app and helper to finish and removes only the obsolete `resources/helper/_internal` runtime after the new installation succeeds. Failed or cancelled setup does not trigger that cleanup. The new helper does not require Python or an installed Rust toolchain. This upgrade path is implemented; its actual Windows execution must be validated with the new installer.

The alpha.3 vendor-uninstaller permission flow does not change update installation privileges. Uninstallr's Setup remains per-user and does not request UAC. The new vendor UAC request applies only when a reviewed EXE needs elevation after an ordinary launch attempt; it does not elevate Electron, change the user's settings/history location, or switch current-user Store scope. An active uninstall or pending permission request continues to block **Restart to update**.

## Download verification and trust

The updater binds the selected installer to its configured repository, release tag, filename, version, architecture, byte count, and SHA-256 checksum. It checks the checksum against GitHub's asset digest and/or the matching `latest.json` manifest, verifies downloaded bytes, and rechecks the cached file immediately before launch. Requests and redirects are restricted to approved GitHub hosts over HTTPS. Failed or incomplete downloads are not offered for installation.

The checksum protects the download's integrity relative to the configured release metadata. The release repository and its publisher remain the source of trust. This project does not sign the EXE or verify an Authenticode publisher signature; a SHA-256 sidecar is not a signing certificate. Microsoft's [SignTool documentation](https://learn.microsoft.com/en-us/windows/win32/seccrypto/signtool) describes certificate-based executable signing and signature verification.

## If no update appears

Check the update source and channel in Settings. Confirm that the release is public and published, its tag/version is higher than the installed version, and its generated installer and metadata match. Draft releases and versions outside the selected channel are not offered. Private repositories, missing checksums, mismatched assets, and failed requests produce update errors. Correct the release or connection and choose **Check for updates** again.

The source contains the installer and updater implementation. A successful build and publication verify packaging and release integrity; installation, uninstall behavior, upgrade, and relaunch still need testing on Windows. Use a local-only build when you want to complete that testing before running the automatic publication workflow.
