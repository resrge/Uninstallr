'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { launchVerifiedInstaller } = require('../src/main/update-launch.cjs');

async function context(t, callback) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uninstallr-handoff-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const acknowledgement = path.join(directory, 'ack');
  const log = path.join(directory, 'install.log');
  const expected = 'READY:42';
  const child = new EventEmitter();
  child.unref = () => { child.unreferenced = true; };
  const spawnProcess = (filename, args, options) => {
    assert.equal(filename, 'Installer.exe');
    assert.equal(options.detached, true);
    assert.equal(options.shell, false);
    setImmediate(() => callback(child, acknowledgement));
    return child;
  };
  return { acknowledgement, expected, log, spawnProcess, child };
}

test('waits for installer acknowledgement before approving app shutdown', async t => {
  const data = await context(t, (_child, ack) => { setTimeout(() => fs.writeFile(ack, 'READY:42'), 20); });
  await launchVerifiedInstaller('Installer.exe', [], { ...data, timeoutMs: 1000 });
  assert.equal(data.child.unreferenced, true);
  await assert.rejects(fs.stat(data.acknowledgement), { code: 'ENOENT' });
});

test('early silent Setup exit leaves app running and reports log location', async t => {
  const data = await context(t, child => { child.emit('exit', 5, null); });
  await assert.rejects(launchVerifiedInstaller('Installer.exe', [], { ...data, timeoutMs: 500 }), /exited before confirming startup.*install\.log/);
  assert.equal(data.child.unreferenced, undefined);
});

test('failed Windows spawn is visible instead of closing Electron', async t => {
  const data = await context(t, child => { child.emit('error', new Error('access denied')); });
  await assert.rejects(launchVerifiedInstaller('Installer.exe', [], { ...data, timeoutMs: 500 }), /access denied/);
});

test('wrong acknowledgement does not authorize application shutdown', async t => {
  const data = await context(t, (_child, ack) => { fs.writeFile(ack, 'READY:999'); });
  await assert.rejects(launchVerifiedInstaller('Installer.exe', [], { ...data, timeoutMs: 500 }), /did not match/);
});

test('missing acknowledgement times out while leaving application open', async t => {
  const data = await context(t, () => {});
  await assert.rejects(launchVerifiedInstaller('Installer.exe', [], { ...data, timeoutMs: 175 }), /did not confirm startup/);
});
