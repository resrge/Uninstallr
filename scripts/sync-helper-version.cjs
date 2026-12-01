'use strict';

// npm's version lifecycle runs after package.json has its new version. Keep the
// Rust package and its existing lock entry aligned without resolving dependencies.
const fs = require('node:fs');
const path = require('node:path');
const { parseVersion } = require('../src/main/update-core.cjs');

function replacePackageVersion(text, heading, expectedName, version, label) {
  const expression = heading === '[package]'
    ? /^\[package\][ \t]*\r?\n([\s\S]*?)(?=^\[|$(?![\s\S]))/gm
    : /^\[\[package\]\][ \t]*\r?\n([\s\S]*?)(?=^\[\[|$(?![\s\S]))/gm;
  let found = 0;
  const updated = text.replace(expression, (block, body) => {
    const names = [...body.matchAll(/^name[ \t]*=[ \t]*"([^"\r\n]+)"[ \t]*(?:#.*)?\r?$/gm)];
    if (names.length !== 1 || names[0][1] !== expectedName) return block;
    found++;
    const versions = [...body.matchAll(/^version[ \t]*=[ \t]*"([^"\r\n]+)"[ \t]*(?:#.*)?\r?$/gm)];
    if (versions.length !== 1) throw new Error(`${label} must contain exactly one helper package version.`);
    return block.replace(/^version([ \t]*=[ \t]*)"[^"\r\n]+"/m, `version$1"${version}"`);
  });
  if (found !== 1) throw new Error(`${label} must contain exactly one ${expectedName} package entry.`);
  return updated;
}

function synchronize(root = path.resolve(__dirname, '..'), { check = false } = {}) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const parsed = parseVersion(pkg.version);
  if (parsed.version !== pkg.version) throw new Error('package.json must contain a semantic version without a v prefix.');
  const definitions = [
    ['helper/Cargo.toml', '[package]'],
    ['helper/Cargo.lock', '[[package]]'],
  ];
  // Validate both files before writing either. A missing lock must be restored,
  // not regenerated against newer dependency versions by this version hook.
  const changes = definitions.map(([relative, heading]) => {
    const filename = path.join(root, relative);
    const before = fs.readFileSync(filename, 'utf8');
    const after = replacePackageVersion(before, heading, 'uninstallr-helper', pkg.version, relative);
    return { filename, before, after };
  }).filter(item => item.before !== item.after);
  if (check && changes.length) throw new Error('The Rust helper version differs from package.json. Run node scripts/sync-helper-version.cjs before building.');
  for (const item of changes) {
    const temporary = `${item.filename}.${process.pid}.tmp`;
    try {
      fs.writeFileSync(temporary, item.after, { flag: 'wx' });
      fs.renameSync(temporary, item.filename);
    } finally { fs.rmSync(temporary, { force: true }); }
  }
  return { version: pkg.version, changed: changes.length };
}

if (require.main === module) {
  try {
    const args = process.argv.slice(2);
    if (args.some(arg => arg !== '--check') || args.length > 1) throw new Error('Usage: node scripts/sync-helper-version.cjs [--check]');
    const result = synchronize(undefined, { check: args.includes('--check') });
    console.log(`Rust helper version: ${result.version}${result.changed ? ' (Cargo metadata synchronized)' : ''}`);
  } catch (error) {
    console.error(`Helper version synchronization failed: ${error.message}`);
    process.exitCode = 1;
  }
}

module.exports = { synchronize, replacePackageVersion };
