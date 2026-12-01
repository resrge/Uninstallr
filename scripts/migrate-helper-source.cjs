'use strict';

// Copying a new source ZIP over an existing checkout does not remove old files.
// Preserve just the obsolete helper sources under ignored build output before
// the publisher fingerprints and commits the new Rust source tree.
const fs = require('node:fs');
const path = require('node:path');

const LEGACY_FILES = Object.freeze([
  'helper/main.py',
  'helper/uninstallr/__init__.py',
  'helper/uninstallr/_version.py',
  'helper/uninstallr/demo.py',
  'helper/uninstallr/engine.py',
  'helper/uninstallr/lifetime.py',
  'helper/uninstallr/models.py',
  'helper/uninstallr/windows.py',
  'scripts/python-tools.ps1',
  'scripts/stamp-helper-version.py',
  'scripts/test-python.cjs',
  'tests/test_helper.py',
  'tests/test_lifetime.py',
  'tests/test_version.py',
  'requirements-build.txt',
]);

function statIfPresent(filename) {
  try { return fs.lstatSync(filename); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function checkParents(root, relative) {
  const parts = relative.split('/');
  let directory = root;
  for (const component of parts.slice(0, -1)) {
    directory = path.join(directory, component);
    const info = statIfPresent(directory);
    if (!info) return;
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw new Error(`Legacy source migration requires a regular directory: ${directory}`);
    }
  }
}

function migrate(root = path.resolve(__dirname, '..')) {
  root = fs.realpathSync(root);
  const found = [];
  // Preflight the whole fixed allowlist before moving anything. User changes
  // are retained byte-for-byte; no content-based deletion or broad sweep.
  for (const relative of LEGACY_FILES) {
    checkParents(root, relative);
    const filename = path.join(root, relative);
    const info = statIfPresent(filename);
    if (!info) continue;
    if (!info.isFile() || info.isSymbolicLink()) throw new Error(`Legacy source is not a regular file: ${relative}`);
    found.push({ relative, filename });
  }
  if (!found.length) return { moved: 0, backup: null };
  const parent = 'build/legacy-python-backup';
  checkParents(root, `${parent}/placeholder`);
  fs.mkdirSync(path.join(root, parent), { recursive: true });
  const backup = fs.mkdtempSync(path.join(root, parent, 'migration-'));
  const moved = [];
  try {
    for (const file of found) {
      const destination = path.join(backup, file.relative);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.renameSync(file.filename, destination);
      moved.push({ ...file, destination });
    }
  } catch (error) {
    // All original parent directories are left in place, so an ordinary failed
    // move can be rolled back without discarding a file created concurrently.
    for (const file of moved.reverse()) {
      if (!statIfPresent(file.filename)) {
        try { fs.renameSync(file.destination, file.filename); } catch { /* retained in backup */ }
      }
    }
    throw new Error(`Legacy source migration stopped: ${error.message}. Any retained backup is at ${backup}`);
  }
  return { moved: found.length, backup };
}

if (require.main === module) {
  try {
    if (process.argv.length !== 2) throw new Error('Usage: node scripts/migrate-helper-source.cjs');
    const result = migrate();
    if (result.moved) console.log(`Preserved ${result.moved} legacy Python source files in ${result.backup}`);
  } catch (error) {
    console.error(`Helper source migration failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { migrate, LEGACY_FILES };
