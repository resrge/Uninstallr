# Uninstallr 0.1.0-alpha.4 — organization & guidance

- The installed-app inventory now groups entries by product family (default), publisher, category, or no grouping. Groups are visual only; each original installation remains independently selectable.
- Conservative local name/publisher rules identify common Microsoft Visual C++/.NET/WebView2 shared runtimes, hardware-related software, developer tools and certain product families. These are **explanations**, not proven dependency records or permission grants.
- The new Recommendations view shows **Always keep**, **Recommended to keep**, **Protected / unavailable**, or **Usage unknown**. No real usage monitoring exists in this build, so it never infers inactivity or recommends automatic removal from a lack of observations.
- Select an item to see its classification, the evidence used, and a **Mark Always keep** action. Preferences are stored in the existing per-user settings file, indexed by the helper's installation identifier. An application marked Keep is excluded from selection and blocked by the main-process uninstall-plan handler. To remove it later, explicitly unmark it first.
- Shared runtimes and hardware drivers are **not automatically deleted**, and family names never imply that similar entries are duplicates. WinGet remains an alternate source and is not mixed with native lists for uninstall batches.

## Update path

This is the next prerelease after alpha.3. Copy the full `Uninstallr` folder's source over your checked-out source **while retaining `.git`**, then run `build-installer.cmd --local-only` to validate on Windows before publishing with `build-installer.cmd`. Inno Setup 7 and the existing GitHub release publisher are unchanged. Never overwrite the Python-based alpha.1 release or alpha.3 tag.

## Known limitations

- The classification catalog is intentionally small and may leave most products as normal applications. It does not call online reputation services or inspect actual dependent processes.
- Keep preferences are per installed helper identifier and are not generalized across unrelated entries or migrated to newly assigned identities.
- The recommendation view is local and read-only except for explicit user Keep selections. No storage reclaim predictions, inactivity recommendations, or driver-deletion functions have been added.
- Actual Windows inventory and installation should be validated on a Windows test environment before distributing alpha.4.
