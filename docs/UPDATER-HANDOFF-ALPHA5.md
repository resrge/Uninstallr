# Alpha.5 installer handoff repair

## Symptom in Alpha.4

A GitHub update could download successfully, but clicking **Restart to update** closed
Uninstallr without an apparent upgrade. `child_process.spawn()` reports that the
installer process was created; it does **not** prove that Inno Setup has initialized
or accepted the original-process and installation-directory arguments.

## Change

The existing installer and updater now coordinate through an unpredictable local
acknowledgement filename in the updater cache. Electron does not close immediately
upon `spawn`:

1. Recheck the cached Setup EXE's SHA-256, size, and MZ header.
2. Spawn the EXE without a shell, passing the existing `/UPDATEPID`, `/DIR`,
   `/RELAUNCH`, and `/LOG` arguments, plus `/UPDATEACK`.
3. Inno validates the original application process and the intended install
   directory. At `PrepareToInstall`, it writes `READY:<PID>` to the acknowledgement
   file before beginning the wait for the original process to exit.
4. Node waits for the matching acknowledgement before it permits `app.quit()`.
5. Inno waits for the app to exit, installs, and attempts to relaunch the app.

Spawn errors, an early child exit, an incorrect acknowledgement, or a 90-second
startup timeout now produce a visible error **without intentionally closing the
running app**. The updater reports the path to `updates/install.log`. Such failures
might still leave a separately launched Setup running; investigate the log and
Windows installer processes before retrying if the timeout occurs.

## Installing alpha.5 from alpha.4

Since alpha.4 has the broken handoff, install alpha.5 manually the first time:
close the running Uninstallr application and run the compiled
`Uninstallr-0.1.0-alpha.5-Setup-x64.exe`. Preserve the existing install directory.
You do not need to remove the application or its settings first.

## Windows validation checklist

- Compile alpha.5 through `build-installer.cmd --local-only` with Inno Setup 7.
- Run the Setup manually and verify that it upgrades alpha.4 without losing
  settings or the Always Keep list.
- Publish a *higher* alpha version from this fixed code, then verify automatic
  download, **Restart to update**, app exit, Setup application and relaunch.
- Check `updates/install.log` after an intentional early Setup failure.
- Confirm that a failed launch leaves the original Uninstallr application open.
- Confirm that an active uninstall queue blocks the update action.
