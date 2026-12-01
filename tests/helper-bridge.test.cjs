'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { HelperClient } = require('../src/main/helper-client.cjs');
const { UninstallQueue } = require('../src/main/queue.cjs');

test('Node and the real Rust helper complete an isolated demo plan, queue, and rescan', { timeout: 30000 }, async () => {
  const client = new HelperClient({ root: path.resolve(__dirname, '..'), demo: true, helperPath: null });
  try {
    const hello = await client.start();
    assert.equal(hello.demo, true);
    assert.equal(hello.version, require('../package.json').version);
    const inventory = await client.request('inventory', { includeWinget: false });
    assert.equal(inventory.demo, true);
    const chosen = inventory.apps.filter(app => app.canUninstall && app.source === 'win32').slice(0, 2);
    assert.equal(chosen.length, 2, 'the demo should exercise a batch');
    const plan = await client.request('plan', { appIds: chosen.map(app => app.id), silent: false });
    assert.equal(plan.items.length, 2);
    const history = [];
    const queue = new UninstallQueue({
      demo: true,
      execute: params => client.request('execute', params, 0),
      record: async result => history.push(result)
    });
    queue.start(plan);
    await queue.completion;
    assert.equal(history.length, 2);
    assert(history.every(row => row.demo && row.status === 'demo'));
    await assert.rejects(client.request('execute', { planId: plan.planId, appId: chosen[0].id }));
    const after = await client.request('inventory', { includeWinget: false });
    assert(chosen.every(app => !after.apps.some(current => current.id === app.id)));
    const leftovers = await client.request('scanLeftovers', { appIds: chosen.map(app => app.id) });
    assert(Array.isArray(leftovers.candidates));
  } finally {
    client.close();
  }
});

test('a helper with a stale application version is rejected before inventory or execution', async () => {
  const client = new HelperClient({ root: path.resolve(__dirname, '..'), demo: true });
  client.candidates = () => [{ executable: 'test-helper', args: [] }];
  client.launch = async () => {};
  client.request = async method => {
    assert.equal(method, 'hello');
    return { demo: true, version: '0.0.0' };
  };
  await assert.rejects(client.start(), /helper version .* does not match Uninstallr/);
  assert.equal(client.ready, false);
});

test('packaged applications use only their bundled helper even when a development override exists', t => {
  const resourcesPath = fs.mkdtempSync(path.join(os.tmpdir(), 'uninstallr-packaged-helper-'));
  t.after(() => fs.rmSync(resourcesPath, { recursive: true, force: true }));
  const executable = path.join(resourcesPath, 'helper', 'uninstallr-helper.exe');
  fs.mkdirSync(path.dirname(executable));
  fs.writeFileSync(executable, 'helper path fixture; this file is never executed');
  const client = new HelperClient({
    root: path.resolve(__dirname, '..'), resourcesPath,
    packaged: true, helperPath: process.execPath,
  });
  assert.equal(client.helperPath, undefined);
  assert.deepEqual(client.candidates(), [{ executable, args: [] }]);
  fs.rmSync(executable);
  assert.throws(() => client.candidates(), /packaged Windows helper is missing/);
});

test('protocol corruption rejects pending work instead of treating it as success', async () => {
  const client = new HelperClient({ root: path.resolve(__dirname, '..'), demo: true });
  let rejected;
  client.pending.set('request-1', { resolve: () => assert.fail('must not resolve'), reject: error => { rejected = error; }, timer: null });
  client.read('not-json\n');
  assert.match(rejected.message, /invalid JSON/);
  assert.equal(client.ready, false);
  assert.equal(client.pending.size, 0);
});
