'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { UninstallQueue } = require('../src/main/queue.cjs');
const { StateStore } = require('../src/main/store.cjs');
const validation = require('../src/main/validation.cjs');

const plan = { planId: 'reviewed-plan', items: [{ appId: 'a', name: 'Alpha' }, { appId: 'b', name: 'Beta' }] };
const result = (appId, status = 'removed') => ({ appId, name: appId, status, rebootRequired: false });

test('IPC accepts identities, never renderer-provided executable commands', () => {
  assert.deepEqual(validation.planParams({ appIds: ['win32:abc'], silent: false }), { appIds: ['win32:abc'], silent: false });
  assert.throws(() => validation.planParams({ appIds: ['a'], command: 'cmd.exe' }), /Unexpected/);
  assert.throws(() => validation.planParams({ appIds: ['a'], silent: 'true' }), /true or false/);
  assert.throws(() => validation.appIds(['a', 'a']), /Duplicate/);
  assert.throws(() => validation.appIds(['a\nrun']));
  assert.throws(() => validation.appIds(Array.from({ length: 51 }, (_, index) => String(index))));
  assert.throws(() => validation.reportParams({ kind: 'history', path: 'C:\\Windows\\system.ini' }));
  assert.throws(() => validation.inventoryParams({ includeWinget: 1 }));
  assert.deepEqual(validation.updateParams({ autoCheck: false }), { autoCheck: false });
  assert.throws(() => validation.updateParams({ autoCheck: 'false' }), /true or false/);
  assert.throws(() => validation.updateParams({ autoCheck: true, repository: 'other/repo' }), /Unexpected/);
});

test('update preferences survive restart and independent WinGet setting changes', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uninstallr-preferences-test-'));
  try {
    // Settings from the original alpha have no update preference yet.
    await fs.writeFile(path.join(directory, 'settings.json'), JSON.stringify({ includeWinget: true }));
    const store = new StateStore(directory);
    await store.init();
    assert.deepEqual(store.settings, { includeWinget: true, updateAutoCheck: true, keepAppIds: [] });
    await store.saveSettings({ updateAutoCheck: false });
    assert.equal(store.settings.includeWinget, true);
    await store.saveSettings({ includeWinget: false });
    const restored = new StateStore(directory);
    await restored.init();
    assert.deepEqual(restored.settings, { includeWinget: false, updateAutoCheck: false, keepAppIds: [] });
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('IPC denies other frames, windows, and changed document URLs', () => {
  const frame = { url: 'file:///app/index.html' };
  const webContents = { mainFrame: frame, isDestroyed: () => false };
  validation.assertTrustedSender({ sender: webContents, senderFrame: frame }, webContents, frame.url);
  assert.throws(() => validation.assertTrustedSender({ sender: webContents, senderFrame: { url: frame.url } }, webContents, frame.url));
  assert.throws(() => validation.assertTrustedSender({ sender: {}, senderFrame: frame }, webContents, frame.url));
  assert.throws(() => validation.assertTrustedSender({ sender: webContents, senderFrame: frame }, webContents, 'https://untrusted.invalid'));
});

test('batch execution is serialized and history is recorded before the next app', async () => {
  const trace = [];
  const queue = new UninstallQueue({
    execute: async ({ appId }) => { trace.push(`execute:${appId}`); await new Promise(resolve => setImmediate(resolve)); return result(appId); },
    record: async value => { trace.push(`record:${value.appId}`); }
  });
  queue.start(plan);
  assert.throws(() => queue.start(plan), /already running/);
  await queue.completion;
  assert.deepEqual(trace, ['execute:a', 'record:a', 'execute:b', 'record:b']);
  assert.equal(queue.running, false);
});

for (const status of ['completed', 'failed', 'cancelled', 'skipped']) {
  test(`a ${status} result stops subsequent uninstalls`, async () => {
    const calls = [];
    const queue = new UninstallQueue({ execute: async ({ appId }) => { calls.push(appId); return result(appId, status); }, record: async () => {} });
    queue.start(plan);
    await queue.completion;
    assert.deepEqual(calls, ['a']);
  });
}

test('reboot-required success stops the queue', async () => {
  const queue = new UninstallQueue({ execute: async ({ appId }) => ({ ...result(appId), rebootRequired: true }), record: async () => {} });
  queue.start(plan);
  const results = await queue.completion;
  assert.equal(results.length, 1);
});

test('stop-after-current lets the running uninstaller finish', async () => {
  let finish;
  const pending = new Promise(resolve => { finish = resolve; });
  const queue = new UninstallQueue({ execute: async ({ appId }) => { await pending; return result(appId); }, record: async () => {} });
  queue.start(plan);
  assert.deepEqual(queue.stop(), { stopping: true });
  assert.equal(queue.running, true);
  finish();
  const results = await queue.completion;
  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'removed');
});

test('history storage failure preserves the current result and stops remaining work', async () => {
  const queue = new UninstallQueue({ execute: async ({ appId }) => result(appId), record: async () => { throw new Error('disk full'); } });
  queue.start(plan);
  const results = await queue.completion;
  assert.equal(results.length, 1);
  assert.match(results[0].logError, /disk full/);
});

test('helper disconnect becomes an uncertain failure and cannot launch the next app', async () => {
  const queue = new UninstallQueue({ execute: async () => { throw new Error('Helper disconnected; check Windows'); }, record: async () => {} });
  queue.start(plan);
  const results = await queue.completion;
  assert.equal(results.length, 1);
  assert.equal(results[0].status, 'failed');
  assert.match(results[0].message, /disconnected/);
});

test('mismatched helper result identity is rejected', async () => {
  const queue = new UninstallQueue({ execute: async () => result('different-app'), record: async () => {} });
  queue.start(plan);
  const results = await queue.completion;
  assert.equal(results[0].appId, 'a');
  assert.equal(results[0].status, 'failed');
  assert.equal(results.length, 1);
});

test('store writes and reads local state; malformed history is preserved and blocks mutations', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uninstallr-test-'));
  try {
    const store = new StateStore(directory);
    await store.init();
    await store.assertHistoryWritable();
    await store.append(result('demo:a', 'demo'));
    await store.saveSettings({ includeWinget: true });
    const next = new StateStore(directory);
    await next.init();
    assert.equal(next.history[0].appId, 'demo:a');
    assert.equal(next.settings.includeWinget, true);
    await fs.writeFile(path.join(directory, 'history.json'), '{broken');
    const broken = new StateStore(directory);
    await broken.init();
    await assert.rejects(broken.assertHistoryWritable());
    assert.equal(await fs.readFile(path.join(directory, 'history.json'), 'utf8'), '{broken');
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('Always keep identifiers persist without altering discovery or update choices', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uninstallr-keeps-'));
  try {
    const store = new StateStore(directory);
    await store.init();
    await store.saveSettings({ keepAppIds: ['win32:entry1','store:entry2'] });
    await store.saveSettings({ includeWinget: true });
    await store.saveSettings({ updateAutoCheck: false });
    const restored = new StateStore(directory); await restored.init();
    assert.deepEqual(restored.settings, {includeWinget:true, updateAutoCheck:false, keepAppIds:['win32:entry1','store:entry2']});
    await restored.saveSettings({ keepAppIds: [] });
    assert.deepEqual(restored.settings.keepAppIds, []);
  } finally { await fs.rm(directory, {recursive:true,force:true}); }
});
