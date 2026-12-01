# Build and publish to GitHub

The build launcher is configured for **`resrge/Uninstallr`**. Its normal run builds the Windows installer, pushes the source, and publishes the installer and update metadata to a GitHub Release.

The automatic workflow creates a **public** repository if it does not exist. Both the source and release downloads will be public. This matches the application's update mechanism: installed copies read public GitHub Releases without a GitHub account or an embedded access token.

## Run the complete workflow

On your Windows x64 machine, install [Git for Windows](https://git-scm.com/downloads/win) and [GitHub CLI](https://cli.github.com/) alongside the build tools listed in the [README](../README.md): Node.js, Rust 1.100.1 with the x64 MSVC toolchain, Microsoft C++ build tools with a Windows SDK, and Inno Setup 7.0 or newer.

Use your existing GitHub CLI login for **`resrge`**. There is no need to sign in again when that account is already active. Open PowerShell in the source folder and run:

```powershell
Set-Location "C:\Projects\Uninstallr"
.\build-installer.cmd
```

You can also double-click `build-installer.cmd`. It keeps the console open when it finishes so you can read the result.

The launcher performs these stages:

1. Preserves any obsolete Python sources in an ignored local backup, synchronizes the Rust package version, and checks the build tools, GitHub CLI account, update destination, and existing Git configuration.
2. Installs npm dependencies, fetches the locked Cargo dependencies, runs the Rust and Node tests, and compiles the native Rust release helper.
3. Packages Electron and compiles the installer with Inno Setup 7.
4. Verifies the generated installer, checksum, and update manifest, then records the completed build against its source files.
5. Creates `resrge/Uninstallr` if needed, commits the project source, and pushes the current branch and matching version tag.
6. Uploads the three release assets to a draft, verifies the upload, and then publishes the release.

Repository creation and publication happen after the installer has been built successfully. A failed build returns an error instead of pushing a release. The current `0.1.0-alpha.3` version will be marked as a prerelease when published.

The source ZIP contains no Git history. For a fresh extraction, the workflow initializes a repository in the project folder. An existing checkout retains its branch and history. The workflow respects `.gitignore`, so dependencies, legacy-source backups, Cargo target directories, build output, installer files, and ignored local credentials are excluded from the source commit. Installers are uploaded as Release assets rather than committed to Git.

Existing Git commit identity settings are preserved. If they are missing, the publisher uses the verified GitHub login and that account's GitHub no-reply address for this repository only. Authentication reuses GitHub CLI; no access token is written into the source or packaged application.

GitHub documents the repository and release operations in [`gh repo create`](https://cli.github.com/manual/gh_repo_create), [`gh release create`](https://cli.github.com/manual/gh_release_create), and [`gh release upload`](https://cli.github.com/manual/gh_release_upload).

## Build options

| Option | Behavior |
| --- | --- |
| No options | Build the installer, push source, and publish a GitHub Release. |
| `--skip-dependencies` | Skip explicit npm installation and Cargo fetch; still run tests, locked Cargo builds, packaging, and publication. A missing locked crate may still be downloaded during compilation. |
| `--local-only` | Build the installer without GitHub account checks, repository creation, pushes, or publication. |
| `--publish-only` | Retry publication of a previous completed default build without recompiling. Its saved build receipt, source, configuration, and assets must still match. |
| `--no-pause` | Return to the terminal immediately after success or failure. |

For a local test build using dependencies already installed by the previous attempt:

```powershell
.\build-installer.cmd --local-only --skip-dependencies
```

After testing that installer and the installed application, run the normal workflow to rebuild and publish:

```powershell
.\build-installer.cmd --skip-dependencies
```

Local-only mode does not create the publication receipt required by `--publish-only`. It is useful for diagnosing a Windows build or testing the application before running the complete publication workflow.

If a push or upload fails after a successful default build, retain its source and generated files and retry:

```powershell
.\build-installer.cmd --publish-only
```

This verifies the saved build receipt, source, configuration, version, and asset identities before proceeding. It does not recompile or replace an already published version. If the source, configuration, or release files changed, run the normal workflow again; a version already used by a published release needs a new version number.

If GitHub published the release but the final confirmation request failed, the retry recognizes and verifies that exact completed release without changing it. An incomplete matching draft resumes only the missing uploads.

## Release contents and automatic updates

The build writes three related files under `dist/installer`:

| File for the current version | Purpose |
| --- | --- |
| `Uninstallr-0.1.0-alpha.3-Setup-x64.exe` | Windows x64 installer |
| `Uninstallr-0.1.0-alpha.3-Setup-x64.exe.sha256` | Installer SHA-256 checksum |
| `latest.json` | Installer version, filename, byte count, platform, architecture, and checksum |

The publisher derives the tag from `package.json`: version `0.1.0-alpha.3` becomes `v0.1.0-alpha.3`. It uses the source commit being published and checks the three files as a set. Keep their generated names intact.

`package.json` is already configured with `updates.owner` set to `resrge`, `updates.repo` set to `Uninstallr`, and `updates.channel` set to `auto`. You do not need to run a separate update configuration command for this repository.

Installed copies automatically check for a newer eligible release. A download happens in the background; the user chooses **Restart to update** to install it. See [App updates](UPDATES.md) for channel and verification behavior.

## Publish the next version

The supplied revision is already alpha.3 and adds vendor-uninstaller UAC support to the alpha.2 Rust port. Build it directly if alpha.3 has not been published.

Change the version before publishing another update. For example, after `0.1.0-alpha.3`, run:

```powershell
Set-Location "C:\Projects\Uninstallr"
npm.cmd version 0.1.0-alpha.4 --no-git-tag-version
.\build-installer.cmd
```

The [npm version command](https://docs.npmjs.com/cli/commands/npm-version) updates `package.json` and its lockfile. Its version hook also updates `helper/Cargo.toml` and the helper package entry in `helper/Cargo.lock`, preserving dependency versions. Keep `--no-git-tag-version`: the build workflow owns the final source commit and release tag. The application, Rust helper, installer, and update metadata share the package version, and mismatches stop the build.

Use a higher version for each published update. Alpha, beta, and release-candidate versions are marked as prereleases; a normal version such as `0.1.0` is a stable release. The workflow does not force-push tags or overwrite published assets.

## Troubleshooting

### Historical alpha.1 recovery: build succeeds but draft identity validation fails

An earlier publisher could finish the installer, save the successful-build receipt, create the repository, and push the branch/tag, then reject the new GitHub draft before uploading its assets. The installer already built in this case, for example:

```text
C:\Projects\Uninstallr\dist\installer\Uninstallr-0.1.0-alpha.1-Setup-x64.exe
```

The faulty check required the release's `target_commitish` field to equal the source commit SHA. GitHub's [release API documentation](https://docs.github.com/en/rest/releases/releases#create-a-release) allows a branch name there and says the field is unused when the Git tag already exists. The corrected publisher verifies the commit resolved by the actual remote tag, along with the saved source/asset identities, instead of using that release field as proof of the tagged commit.

**Recover the existing build before replacing its source files.** Copying the corrected source into the old project first would change the source fingerprint and invalidate its saved receipt. Rebuilding is unnecessary for this publication error.

1. Leave the original `C:\Projects\Uninstallr` folder, its build receipt, Git metadata, and `dist\installer` files unchanged.
2. Extract the separately supplied `Uninstallr-Publish-Recovery` ZIP outside that folder, for example to `C:\Projects\Uninstallr-Publish-Recovery`.
3. Run the external launcher from PowerShell:

```powershell
& "C:\Projects\Uninstallr-Publish-Recovery\resume-publish.cmd"
```

The launcher defaults to the original project at `C:\Projects\Uninstallr` and reuses the existing `resrge` GitHub CLI login. It reads the original publisher and receipt without changing them, verifies the source, built files, tag, and existing draft, uploads missing matching assets, and publishes that draft. It does not create a repository or a new release, change Git history, rebuild, or bump the version. A mismatched receipt, tag, or asset remains an error.

The older project's regular `build-installer.cmd --publish-only` still uses its older validation; the external launcher is the recovery route for this particular failure. The recovery performs its checks against the actual draft when run; no live draft inspection or successful publication is implied by these instructions.

After recovery confirms publication of `v0.1.0-alpha.1`, apply the current source revision, preserving the existing Git metadata. The first Rust port was alpha.2; this source is already alpha.3. Build it directly if alpha.3 has not been published:

```powershell
Set-Location "C:\Projects\Uninstallr"
.\build-installer.cmd
```

Keep the already published `v0.1.0-alpha.1` tag and assets. The normal workflow remains unchanged for later versions.

### The GitHub account check fails

Check the CLI session:

```powershell
gh auth status --hostname github.com
```

If `resrge` is already authenticated but another account is active, select it:

```powershell
gh auth switch --hostname github.com --user resrge
```

Only if the CLI reports that no usable login exists, sign in:

```powershell
gh auth login --hostname github.com --git-protocol https --web
```

A browser's GitHub session and GitHub CLI's credentials are separate. The build uses the CLI session. See GitHub's [`gh auth status`](https://cli.github.com/manual/gh_auth_status) documentation for active-account behavior.

### The existing repository or remote does not match

The publisher stops if `origin` points elsewhere, an existing target repository is private, or the remote history cannot accept a normal push. It does not change repository visibility, replace unrelated remotes, discard commits, or force-push.

Inspect the local destination:

```powershell
git remote -v
git status
```

If `resrge/Uninstallr` already contains source history, use a checkout of that history. For example:

```powershell
Set-Location "C:\Projects"
git clone https://github.com/resrge/Uninstallr.git Uninstallr-github
Set-Location ".\Uninstallr-github"
```

Copy the updated source into that checkout, preserve its Git metadata, and run the build there. A repository configured with branch protection may require its normal review process before a direct push is permitted.

### Electron packaging reports a missing `author`

The corrected source contains an author and explicit Windows company metadata. To repair the package metadata in an older checkout:

```powershell
npm.cmd pkg set author=resrge
```

Then use the corrected build scripts and rerun the builder. This field supplies application metadata; it is separate from your GitHub authentication.

### A version already exists

Choose a new package version and rebuild. An installer rebuilt under the same version may have different bytes, so published assets are not replaced automatically. For an interrupted unpublished draft, retry the original completed build with `--publish-only`; conflicting source or asset identities stop publication with an error.

## Other repository arrangements

The automatic launcher is intentionally configured for the requested `resrge/Uninstallr` destination. A different owner, a private source repository, or a separate public download repository needs an explicit configuration change and a corresponding publication workflow.

For a local build that reads updates from a different public repository, configure it before building, and use local-only mode:

```powershell
npm.cmd run configure:updates -- resrge Uninstallr-Releases
.\build-installer.cmd --local-only
```

The configuration command edits `package.json`; it does not create or publish a repository. Publish the matching installer, checksum, and manifest to that chosen public repository separately. Restore `resrge/Uninstallr` before using the standard automatic publisher again:

```powershell
npm.cmd run configure:updates -- resrge Uninstallr
```
