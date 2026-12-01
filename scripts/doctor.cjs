'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const [nodeMajor, nodeMinor] = process.versions.node.split('.').map(Number);
let failed = false;

function check(label, ok, detail) {
  console.log(`${ok ? 'OK' : 'CHECK'}  ${label}: ${detail}`);
  if (!ok) failed = true;
}

check('Node.js', nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 12), `${process.versions.node} (22.12.0 or newer required)`);
console.log(`INFO  Platform: ${process.platform}/${process.arch}${process.platform === 'win32' ? '' : ' (sample/demo mode only)'}`);

try {
  const electron = require(path.join(root, 'node_modules', 'electron', 'package.json'));
  const pathFile = path.join(root, 'node_modules', 'electron', 'path.txt');
  let binaryPresent = false;
  if (fs.existsSync(pathFile)) {
    const relativePath = fs.readFileSync(pathFile, 'utf8').trim();
    binaryPresent = fs.existsSync(path.join(root, 'node_modules', 'electron', 'dist', relativePath));
  }
  check('Electron', binaryPresent, `${electron.version}${binaryPresent ? ' with runtime downloaded' : '; runtime download is missing, reinstall dependencies'}`);
} catch {
  check('Electron', false, 'not installed; run npm install (or npm ci when a lockfile exists)');
}

const candidates = [];
if (process.env.UNINSTALLR_PYTHON) {
  if (path.isAbsolute(process.env.UNINSTALLR_PYTHON) && fs.existsSync(process.env.UNINSTALLR_PYTHON)) {
    candidates.push({command: process.env.UNINSTALLR_PYTHON, prefix: []});
  } else {
    console.log('CHECK  Python override: UNINSTALLR_PYTHON must be the absolute path to an existing interpreter');
    failed = true;
  }
} else {
  const venv = path.join(root, '.venv', process.platform === 'win32' ? 'Scripts' : 'bin', process.platform === 'win32' ? 'python.exe' : 'python');
  if (fs.existsSync(venv)) candidates.push({command: venv, prefix: []});
  else if (process.platform === 'win32') candidates.push({command: 'py.exe', prefix: ['-3']}, {command: 'python.exe', prefix: []});
  else candidates.push({command: 'python3', prefix: []});
}

let python = null;
for (const candidate of candidates) {
  const probe = spawnSync(candidate.command, [...candidate.prefix, '-I', '-B', '-c', 'import json,platform,struct,sys; print(json.dumps({"version":list(sys.version_info[:3]),"executable":sys.executable,"bits":struct.calcsize("P")*8,"implementation":platform.python_implementation()}))'], {
    encoding: 'utf8', windowsHide: true, shell: false, timeout: 10000, maxBuffer: 65536,
  });
  if (probe.error || probe.status !== 0) continue;
  try {
    const info = JSON.parse(probe.stdout);
    if (info.version[0] === 3 && info.version[1] >= 11) {
      python = info;
      break;
    }
  } catch { /* Try the next interpreter. */ }
}
check('Python', Boolean(python), python ? `${python.version.join('.')} ${python.bits}-bit (${python.executable})` : 'Python 3.11+ was not found; set UNINSTALLR_PYTHON to the interpreter path');
check('Helper source', fs.existsSync(path.join(root, 'helper', 'main.py')), 'helper/main.py');
const packaged = fs.existsSync(path.join(root, 'build', 'resources', 'helper', 'uninstallr-helper.exe'));
console.log(`INFO  Packaged helper: ${packaged ? 'present' : 'not built; not required for development'}`);
console.log('INFO  No installed-application scan, registry write, uninstall, or cleanup was performed.');
process.exitCode = failed ? 1 : 0;
