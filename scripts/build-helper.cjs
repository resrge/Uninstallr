'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const WINDOWS_TARGET = 'x86_64-pc-windows-msvc';
const targetDirectory = path.join(root, 'helper', 'target');
const RUST_SETUP = process.platform === 'win32'
  ? 'Install Rust with rustup from https://rust-lang.org/install, then run rustup toolchain install 1.100.1-x86_64-pc-windows-msvc --profile minimal. Install Visual Studio Build Tools with Desktop development with C++ (MSVC x64/x86 tools and a Windows 10/11 SDK). Reopen the terminal after installation.'
  : 'Install Rust with rustup from https://rust-lang.org/install, then run rustup toolchain install 1.100.1 --profile minimal. Reopen the terminal after installation.';

function run(command, args, label, { capture = false, timeout, env = process.env } = {}) {
  const result = spawnSync(command, args, {
    cwd: root, shell: false, windowsHide: true, env,
    ...(capture ? { encoding: 'utf8', maxBuffer: 1024 * 1024 } : { stdio: 'inherit' }),
    ...(timeout ? { timeout } : {}),
  });
  if (result.error || result.status !== 0) {
    const detail = result.error?.message || result.stderr?.trim() || `exit ${result.status ?? result.signal}`;
    throw new Error(`${label} failed: ${detail}`);
  }
  return capture ? result.stdout.trim() : undefined;
}

function synchronizeVersion() {
  run(process.execPath, [path.join(__dirname, 'sync-helper-version.cjs')], 'Synchronizing the helper version');
}

function prepareSource() {
  run(process.execPath, [path.join(__dirname, 'migrate-helper-source.cjs')], 'Preserving obsolete helper sources');
  synchronizeVersion();
}

function requiredRustVersion() {
  const config = fs.readFileSync(path.join(root, 'rust-toolchain.toml'), 'utf8');
  const version = /^\s*channel\s*=\s*"(\d+\.\d+\.\d+)"\s*$/m.exec(config)?.[1];
  if (!version) throw new Error('rust-toolchain.toml must pin an exact stable Rust version.');
  return version;
}

function inspectToolchain({ checkLinker = false } = {}) {
  const rustc = process.platform === 'win32' ? 'rustc.exe' : 'rustc';
  const cargo = process.platform === 'win32' ? 'cargo.exe' : 'cargo';
  const env = cargoEnvironment();
  let rustInfo;
  let cargoVersion;
  try {
    rustInfo = run(rustc, ['--version', '--verbose'], 'Rust compiler check', { capture: true, timeout: 60000, env });
    cargoVersion = run(cargo, ['--version'], 'Cargo check', { capture: true, timeout: 60000, env });
  } catch (error) {
    throw new Error(`${error.message}\n${RUST_SETUP}`);
  }
  const version = /^release:\s*(\S+)$/m.exec(rustInfo)?.[1];
  const host = /^host:\s*(\S+)$/m.exec(rustInfo)?.[1];
  const required = requiredRustVersion();
  if (version !== required) {
    throw new Error(`This project pins Rust ${required}; the selected rustc reports ${version || 'an unknown version'}. Run rustup toolchain install ${required} --profile minimal and use this project folder's toolchain.`);
  }
  if (!host) throw new Error('rustc did not report its host target. Repair the Rust installation.');
  if (process.platform === 'win32' && (process.arch !== 'x64' || host !== WINDOWS_TARGET)) {
    throw new Error(`Windows builds require x64 Node.js and Rust ${required}-${WINDOWS_TARGET}; found Node ${process.arch} and Rust ${host}. Install the x64 MSVC Rust toolchain instead of the GNU or ARM toolchain.`);
  }
  if (process.platform === 'win32') {
    const libDirectory = run(rustc, ['--print', 'target-libdir', '--target', WINDOWS_TARGET], 'Rust Windows target check', { capture: true, timeout: 15000, env });
    if (!fs.existsSync(libDirectory) || !fs.readdirSync(libDirectory).some(name => /^libstd-.*\.rlib$/.test(name))) {
      throw new Error(`Rust's Windows x64 standard library is missing. Run rustup target add ${WINDOWS_TARGET} --toolchain ${required}.`);
    }
    if (checkLinker) {
      // Compile a tiny program to verify the actual MSVC linker and Windows SDK,
      // including rustc's normal discovery outside a Developer Command Prompt.
      const probeRoot = path.join(root, 'build', 'toolchain-check');
      fs.mkdirSync(probeRoot, { recursive: true });
      const directory = fs.mkdtempSync(path.join(probeRoot, 'msvc-'));
      try {
        const source = path.join(directory, 'check.rs');
        fs.writeFileSync(source, 'fn main() {}\n');
        run(rustc, [source, '--crate-name', 'uninstallr_toolchain_check', '--target', WINDOWS_TARGET, '-C', 'target-feature=+crt-static', '-o', path.join(directory, 'check.exe')], 'MSVC linker / Windows SDK check', { capture: true, timeout: 60000, env });
      } catch (error) {
        throw new Error(`${error.message}\n${RUST_SETUP}`);
      } finally {
        fs.rmSync(directory, { recursive: true, force: true });
      }
    }
  }
  return { rustc, cargo, version, host, cargoVersion };
}

function cargoArguments(command, { release = false } = {}) {
  const args = [command, '--locked', '--manifest-path', path.join(root, 'helper', 'Cargo.toml'), '--target-dir', targetDirectory];
  if (process.platform === 'win32') args.push('--target', WINDOWS_TARGET);
  if (release) args.push('--release');
  return args;
}

function cargoEnvironment() {
  if (process.platform !== 'win32') return process.env;
  // Pin the Windows CRT choice for every Rust dependency as well as our crate.
  // User/global RUSTFLAGS must not quietly reintroduce a separate VC runtime.
  const env = {
    ...process.env,
    RUSTUP_TOOLCHAIN: `${requiredRustVersion()}-${WINDOWS_TARGET}`,
    CARGO_ENCODED_RUSTFLAGS: '-C\x1ftarget-feature=+crt-static',
  };
  delete env.RUSTFLAGS;
  return env;
}

function checkInputs() {
  for (const relative of ['helper/Cargo.toml', 'helper/Cargo.lock', 'helper/build.rs', 'helper/src/main.rs', 'rust-toolchain.toml', '.cargo/config.toml']) {
    if (!fs.existsSync(path.join(root, relative))) {
      throw new Error(`${relative} is missing. Restore the complete source and committed Cargo.lock before building; dependencies will not be unlocked automatically.`);
    }
  }
}

function helperBinary({ release = false } = {}) {
  const parts = [targetDirectory];
  if (process.platform === 'win32') parts.push(WINDOWS_TARGET);
  parts.push(release ? 'release' : 'debug', process.platform === 'win32' ? 'uninstallr-helper.exe' : 'uninstallr-helper');
  return path.join(...parts);
}

function verifyVersion(executable, version) {
  if (!fs.existsSync(executable) || fs.statSync(executable).size === 0) {
    throw new Error(`The helper executable is missing or empty: ${executable}`);
  }
  const reported = run(executable, ['--version'], 'Helper version check', { capture: true, timeout: 15000 });
  if (reported !== version) throw new Error(`The helper reports ${JSON.stringify(reported)} instead of package version ${version}. The stale helper will not be packaged.`);
}

function sha256(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function directoryHashes(directory, prefix = '') {
  const info = fs.lstatSync(directory);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`A regular license directory is required: ${directory}`);
  const hashes = {};
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const file = path.join(directory, entry.name);
    const relative = prefix + entry.name;
    if (entry.isDirectory()) Object.assign(hashes, directoryHashes(file, relative + '/'));
    else if (entry.isFile()) hashes[relative] = sha256(file);
    else throw new Error(`A regular license file is required: ${file}`);
  }
  return hashes;
}

function sourceHashes() {
  const files = ['package.json', 'rust-toolchain.toml', '.cargo/config.toml', 'helper/Cargo.toml', 'helper/Cargo.lock', 'helper/build.rs', 'helper/THIRD-PARTY-NOTICES.txt', 'scripts/build-helper.cjs', 'scripts/sync-helper-version.cjs', 'scripts/migrate-helper-source.cjs'];
  function visit(directory) {
    if (!fs.existsSync(path.join(root, directory))) return;
    for (const entry of fs.readdirSync(path.join(root, directory), { withFileTypes: true })) {
      const relative = `${directory}/${entry.name}`;
      if (entry.isDirectory()) visit(relative);
      else if (entry.isFile()) files.push(relative);
      else throw new Error(`The helper build input must be a regular file: ${relative}`);
    }
  }
  visit('helper/src');
  visit('helper/tests');
  const licenses = directoryHashes(path.join(root, 'helper', 'licenses'), 'helper/licenses/');
  return Object.fromEntries([...files.map(file => [file, sha256(path.join(root, file))]), ...Object.entries(licenses)].sort(([left], [right]) => left.localeCompare(right)));
}

function helperIsCurrent(directory, version) {
  try {
    const allowed = new Set(['uninstallr-helper.exe', 'build-info.json', 'THIRD-PARTY-NOTICES.txt', 'licenses']);
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    if (entries.length !== allowed.size || entries.some(entry => !allowed.has(entry.name) || (entry.name === 'licenses' ? !entry.isDirectory() : !entry.isFile()))) return false;
    const executable = path.join(directory, 'uninstallr-helper.exe');
    const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'build-info.json'), 'utf8'));
    const current = sourceHashes();
    const bundledLicenses = directoryHashes(path.join(directory, 'licenses'), 'helper/licenses/');
    const expectedLicenses = Object.entries(current).filter(([name]) => name.startsWith('helper/licenses/'));
    if (Object.keys(bundledLicenses).length !== expectedLicenses.length ||
        !expectedLicenses.every(([name, hash]) => bundledLicenses[name] === hash)) return false;
    if (metadata.schemaVersion !== 1 || metadata.backend !== 'rust' || metadata.target !== WINDOWS_TARGET ||
        metadata.profile !== 'release' || metadata.staticCrt !== true || metadata.version !== version ||
        metadata.rustVersion !== requiredRustVersion() || metadata.sha256 !== sha256(executable) ||
        sha256(path.join(directory, 'THIRD-PARTY-NOTICES.txt')) !== current['helper/THIRD-PARTY-NOTICES.txt'] ||
        !metadata.files || Object.keys(metadata.files).length !== Object.keys(current).length ||
        !Object.entries(current).every(([name, hash]) => metadata.files[name] === hash)) return false;
    verifyVersion(executable, version);
    return true;
  } catch { return false; }
}

function publishHelper(executable, version, toolchain, files) {
  const resources = path.join(root, 'build', 'resources');
  const destination = path.join(resources, 'helper');
  fs.mkdirSync(resources, { recursive: true });
  const staging = fs.mkdtempSync(path.join(resources, '.helper-'));
  const previous = path.join(resources, `.helper-previous-${randomUUID()}`);
  let movedPrevious = false;
  let published = false;
  try {
    const stagedExecutable = path.join(staging, 'uninstallr-helper.exe');
    fs.copyFileSync(executable, stagedExecutable);
    verifyVersion(stagedExecutable, version);
    fs.copyFileSync(path.join(root, 'helper', 'THIRD-PARTY-NOTICES.txt'), path.join(staging, 'THIRD-PARTY-NOTICES.txt'));
    fs.cpSync(path.join(root, 'helper', 'licenses'), path.join(staging, 'licenses'), { recursive: true, force: false, errorOnExist: true });
    const metadata = {
      schemaVersion: 1, backend: 'rust', version, target: WINDOWS_TARGET,
      profile: 'release', staticCrt: true, rustVersion: toolchain.version,
      sha256: sha256(stagedExecutable), files,
    };
    fs.writeFileSync(path.join(staging, 'build-info.json'), JSON.stringify(metadata, null, 2) + '\n');
    if (fs.existsSync(destination)) {
      fs.renameSync(destination, previous);
      movedPrevious = true;
    }
    try {
      fs.renameSync(staging, destination);
      published = true;
    } catch (error) {
      if (movedPrevious) fs.renameSync(previous, destination);
      movedPrevious = false;
      throw error;
    }
    console.log(`Rust helper built: ${path.join(destination, 'uninstallr-helper.exe')}`);
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
    if (published && movedPrevious) fs.rmSync(previous, { recursive: true, force: true });
  }
}

function buildHelper({ windowsRelease = false, toolchain } = {}) {
  if (windowsRelease && (process.platform !== 'win32' || process.arch !== 'x64')) {
    throw new Error('Build the Windows release helper on x64 Windows with the MSVC Rust toolchain. A non-Windows demo build is not a Windows release.');
  }
  prepareSource();
  checkInputs();
  toolchain ||= inspectToolchain();
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  const before = windowsRelease ? sourceHashes() : null;
  const args = [...cargoArguments('build', { release: windowsRelease }), '--bin', 'uninstallr-helper'];
  try {
    run(toolchain.cargo, args, 'Rust helper build', { env: cargoEnvironment() });
  } catch (error) {
    throw new Error(`${error.message}${process.platform === 'win32' ? '\n' + RUST_SETUP : ''}`);
  }
  const executable = helperBinary({ release: windowsRelease });
  verifyVersion(executable, version);
  if (windowsRelease) {
    if (JSON.stringify(sourceHashes()) !== JSON.stringify(before)) {
      throw new Error('The Rust build inputs changed during compilation. Retry after saving all source changes; this helper was not published.');
    }
    publishHelper(executable, version, toolchain, before);
  }
  else console.log(`Development Rust helper ready: ${executable}`);
  return executable;
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.length === 1 && args[0] === '--check-toolchain') {
      console.log(JSON.stringify(inspectToolchain({ checkLinker: true })));
    } else if (args.length === 0 || (args.length === 1 && args[0] === '--windows-release')) {
      buildHelper({ windowsRelease: args[0] === '--windows-release' });
    } else {
      throw new Error('Usage: node scripts/build-helper.cjs [--windows-release | --check-toolchain]');
    }
  } catch (error) {
    console.error(`Rust helper build failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { root, WINDOWS_TARGET, RUST_SETUP, run, synchronizeVersion, prepareSource, inspectToolchain, cargoArguments, cargoEnvironment, checkInputs, helperBinary, verifyVersion, sourceHashes, helperIsCurrent, buildHelper };
