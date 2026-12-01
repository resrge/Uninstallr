'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const candidates = [];
if (process.env.UNINSTALLR_PYTHON) {
  if (!path.isAbsolute(process.env.UNINSTALLR_PYTHON) || !fs.existsSync(process.env.UNINSTALLR_PYTHON)) {
    console.error('UNINSTALLR_PYTHON must be an absolute path to an existing Python interpreter.');
    process.exit(1);
  }
  candidates.push({command: process.env.UNINSTALLR_PYTHON, prefix: []});
} else {
  const venv = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
  if (fs.existsSync(venv)) candidates.push({command: venv, prefix: []});
  else if (process.platform === 'win32') candidates.push({command: 'py.exe', prefix: ['-3']}, {command: 'python.exe', prefix: []});
  else candidates.push({command: 'python3', prefix: []});
}

let chosen = null;
for (const candidate of candidates) {
  const result = spawnSync(candidate.command, [...candidate.prefix, '-I', '-B', '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 11) else 1)'], {
    cwd: root, shell: false, windowsHide: true, timeout: 10000, stdio: 'ignore',
  });
  if (!result.error && result.status === 0) { chosen = candidate; break; }
}
if (!chosen) {
  console.error('Python 3.11+ was not found. Install Python or set UNINSTALLR_PYTHON to its full path.');
  process.exit(1);
}
const result = spawnSync(chosen.command, [...chosen.prefix, '-B', '-m', 'unittest', 'discover', '-s', 'tests', '-p', 'test_*.py', '-v'], {
  cwd: root, shell: false, windowsHide: true, stdio: 'inherit',
});
if (result.error) console.error(result.error.message);
process.exitCode = result.status === 0 ? 0 : 1;
