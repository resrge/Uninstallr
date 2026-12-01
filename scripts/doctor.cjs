'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { inspectToolchain, checkInputs, verifyVersion } = require('./build-helper.cjs');
const { HelperClient } = require('../src/main/helper-client.cjs');

const root = path.resolve(__dirname, '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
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
  check('Electron', false, 'not installed; run npm ci');
}

try {
  const toolchain = inspectToolchain();
  check('Rust', true, `${toolchain.version} (${toolchain.host}); ${toolchain.cargoVersion}`);
  if (process.platform === 'win32') console.log('INFO  The Windows builder also compiles a small MSVC/SDK probe before downloading dependencies.');
} catch (error) {
  check('Rust', false, error.message);
}

try {
  checkInputs();
  check('Rust source and lockfile', true, 'helper/Cargo.toml, Cargo.lock, source, and pinned toolchain/config are present');
} catch (error) {
  check('Rust source and lockfile', false, error.message);
}

try {
  const client = new HelperClient({ root, demo: true });
  const [{ executable }] = client.candidates();
  verifyVersion(executable, packageJson.version);
  check('Development helper', true, `${packageJson.version}: ${executable}`);
} catch (error) {
  check('Development helper', false, error.message);
}

const packaged = fs.existsSync(path.join(root, 'build', 'resources', 'helper', 'uninstallr-helper.exe'));
console.log(`INFO  Packaged Windows helper: ${packaged ? 'present' : 'not built; not required for development'}`);
console.log('INFO  No installed-application scan, registry write, uninstall, or cleanup was performed.');
process.exitCode = failed ? 1 : 0;
