'use strict';

// Keep Electron alive until Setup explicitly acknowledges successful startup.
// `spawn` alone only proves CreateProcess was accepted, not that Inno has
// initialized, verified /UPDATEPID, or reached its application-exit wait.
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');

async function launchVerifiedInstaller(filename, args, { acknowledgement, expected, log, timeoutMs = 90000,
  spawnProcess = spawn, readFile = fs.readFile, rm = fs.rm } = {}) {
  if (!acknowledgement || !expected || !log) throw new Error('Updater readiness parameters are missing.');
  await rm(acknowledgement, { force: true });
  const child = spawnProcess(filename, args, { shell: false, detached: true, stdio: 'ignore', windowsHide: false });
  let failure = null;
  let exited = false;
  let exitCode = null;
  child.on('error', error => { failure = error; });
  child.on('exit', (code, signal) => { exited = true; exitCode = signal || code; });
  const deadline = Date.now() + timeoutMs;
  try {
    while (Date.now() < deadline) {
      if (failure) throw new Error(`Windows could not start the update installer: ${failure.message}. Log: ${log}`);
      // Readiness is acknowledged only after the Inno startup checks.
      const ready = await readFile(acknowledgement, 'utf8').catch(error => {
        if (error.code === 'ENOENT') return null;
        throw error;
      });
      if (ready !== null) {
        if (ready !== expected) throw new Error(`Installer readiness acknowledgement did not match. Log: ${log}`);
        child.unref?.();
        return;
      }
      if (exited) throw new Error(`The installer exited before confirming startup (exit: ${exitCode}). Log: ${log}`);
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    throw new Error(`The installer did not confirm startup within ${Math.ceil(timeoutMs / 1000)} seconds. Uninstallr remains open. Check Windows permission prompts or the log: ${log}`);
  } finally {
    await rm(acknowledgement, { force: true }).catch(() => {});
  }
}

module.exports = { launchVerifiedInstaller };
