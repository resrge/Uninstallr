'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { migrate, LEGACY_FILES } = require('../scripts/migrate-helper-source.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'uninstallr-migrate-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (relative, content) => {
    const filename = path.join(root, relative);
    fs.mkdirSync(path.dirname(filename), { recursive: true });
    fs.writeFileSync(filename, content);
    return filename;
  };
  return { root, write };
}

test('overlay migration preserves edited legacy files and leaves Rust, Git, and unrelated files intact', t => {
  const f = fixture(t);
  for (const relative of LEGACY_FILES) f.write(relative, `User-edited contents of ${relative}\r\n`);
  const untouched = ['helper/src/main.rs', '.git/config', 'helper/my-notes.py', '.venv/keep.txt', 'build/keep.txt'];
  for (const relative of untouched) f.write(relative, 'keep');
  const result = migrate(f.root);
  assert.equal(result.moved, LEGACY_FILES.length);
  assert.ok(result.backup.startsWith(path.join(f.root, 'build', 'legacy-python-backup')));
  for (const relative of LEGACY_FILES) {
    assert.equal(fs.existsSync(path.join(f.root, relative)), false);
    assert.equal(fs.readFileSync(path.join(result.backup, relative), 'utf8'), `User-edited contents of ${relative}\r\n`);
  }
  for (const relative of untouched) assert.equal(fs.readFileSync(path.join(f.root, relative), 'utf8'), 'keep');
  assert.deepEqual(migrate(f.root), { moved: 0, backup: null });
});

test('later overlay backups never replace an earlier saved source revision', t => {
  const f = fixture(t);
  f.write('helper/main.py', 'first edit');
  const first = migrate(f.root);
  f.write('helper/main.py', 'second edit');
  const second = migrate(f.root);
  assert.notEqual(first.backup, second.backup);
  assert.equal(fs.readFileSync(path.join(first.backup, 'helper/main.py'), 'utf8'), 'first edit');
  assert.equal(fs.readFileSync(path.join(second.backup, 'helper/main.py'), 'utf8'), 'second edit');
});

test('an unexpected legacy path type fails before moving any source', t => {
  const f = fixture(t);
  f.write('helper/main.py', 'keep');
  fs.mkdirSync(path.join(f.root, 'requirements-build.txt'));
  assert.throws(() => migrate(f.root), /not a regular file/);
  assert.equal(fs.readFileSync(path.join(f.root, 'helper/main.py'), 'utf8'), 'keep');
  assert.equal(fs.existsSync(path.join(f.root, 'build')), false);
});

test('migration refuses a redirected source directory without touching its target', t => {
  const f = fixture(t);
  const external = path.join(f.root, 'other-source');
  fs.mkdirSync(external);
  fs.writeFileSync(path.join(external, 'main.py'), 'external source');
  fs.symlinkSync(external, path.join(f.root, 'helper'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => migrate(f.root), /regular directory/);
  assert.equal(fs.readFileSync(path.join(external, 'main.py'), 'utf8'), 'external source');
});

test('migration refuses a redirected backup directory before moving source', t => {
  const f = fixture(t);
  f.write('helper/main.py', 'keep');
  const external = path.join(f.root, 'elsewhere');
  fs.mkdirSync(external);
  fs.symlinkSync(external, path.join(f.root, 'build'), process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(() => migrate(f.root), /regular directory/);
  assert.equal(fs.readFileSync(path.join(f.root, 'helper/main.py'), 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(external), []);
});
