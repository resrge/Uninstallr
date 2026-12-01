'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { UpdateService } = require('../src/main/updater.cjs');

const currentVersion = '0.1.0-alpha.1';
const nextVersion = '0.1.0-alpha.2';
const config = { owner: 'ExampleOwner', repo: 'Uninstallr', channel: 'preview' };
const releaseTag = `v${nextVersion}`;
const fileName = `Uninstallr-${nextVersion}-Setup-x64.exe`;
const releaseURL = `https://api.github.com/repos/${config.owner}/${config.repo}/releases?per_page=100`;
const downloadBase = `https://github.com/${config.owner}/${config.repo}/releases/download/${releaseTag}`;
const installerURL = `${downloadBase}/${fileName}`;
const manifestURL = `${downloadBase}/latest.json`;
const digest = value => createHash('sha256').update(value).digest('hex');
const jsonResponse = value => new Response(JSON.stringify(value), { headers: { 'content-type': 'application/json' } });

async function fixture(t, options = {}) {
  const cacheDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'uninstallr-updater-test-'));
  const payload = options.payload || Buffer.from('MZ' + 'synthetic installer bytes for a network-free test '.repeat(80));
  const sha256 = digest(payload);
  const asset = { name: fileName, state: 'uploaded', size: payload.length, digest: `sha256:${sha256}`, browser_download_url: installerURL };
  const manifest = { schemaVersion: 1, version: nextVersion, platform: 'win32', arch: 'x64', file: fileName, sha256, size: payload.length };
  const release = {
    tag_name: releaseTag, draft: false, prerelease: true, published_at: '2026-11-30T12:00:00Z', body: 'A tested preview update.',
    assets: [asset, { name: 'latest.json', state: 'uploaded', size: 512, browser_download_url: manifestURL }]
  };
  const calls = [];
  const launches = [];
  const services = [];
  const data = {
    payload, sha256, asset, manifest, release, calls, launches, cacheDirectory,
    cachedInstaller: path.join(cacheDirectory, sha256, fileName),
    installContext: { processId: 1234, installDirectory: path.join(os.tmpdir(), 'Program Files', 'Uninstallr') },
    network: null,
    launch: null,
    defaultResponse(url) {
      if (url === releaseURL) return jsonResponse([release]);
      if (url === manifestURL) return jsonResponse(manifest);
      if (url === installerURL) return new Response(payload, { headers: { 'content-length': String(payload.length) } });
      throw new Error(`Unexpected test URL: ${url}`);
    },
    makeService(overrides = {}) {
      const service = new UpdateService({
        currentVersion, config, cacheDirectory, enabled: true, autoCheck: true,
        clock: () => Date.parse('2026-11-30T12:30:00Z'),
        fetcher: async (url, request) => {
          calls.push({ url, request });
          return data.network ? data.network(url, request) : data.defaultResponse(url);
        },
        launchInstaller: async (file, args) => {
          launches.push({ file, args });
          if (data.launch) await data.launch(file, args);
        },
        ...overrides
      });
      services.push(service);
      return service;
    }
  };
  data.service = data.makeService(options.service);
  t.after(async () => {
    for (const service of services) service.dispose();
    await fs.rm(cacheDirectory, { recursive: true, force: true });
  });
  return data;
}

async function assertNoCachedInstaller(data) {
  await assert.rejects(fs.stat(data.cachedInstaller), { code: 'ENOENT' });
  const folder = path.dirname(data.cachedInstaller);
  const contents = await fs.readdir(folder).catch(error => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
  assert.equal(contents.some(name => name.endsWith('.part')), false, 'failed downloads leave no partial file');
  assert.equal(data.launches.length, 0);
}

test('a matching published release downloads, verifies, and installs only after an explicit request', async t => {
  const data = await fixture(t);
  const states = [];
  data.service.on('state', state => states.push(state));
  const state = await data.service.check();
  assert.equal(state.status, 'ready');
  assert.equal(state.version, nextVersion);
  assert.equal(state.progress, 1);
  assert.equal(state.downloadedBytes, data.payload.length);
  assert.equal(state.releaseNotes, data.release.body);
  assert.deepEqual(await fs.readFile(data.cachedInstaller), data.payload);
  assert.deepEqual(data.calls.map(call => call.url), [releaseURL, manifestURL, installerURL]);
  assert.equal(data.launches.length, 0, 'checking never launches an installer');
  assert.ok(states.some(value => value.status === 'checking'));
  assert.ok(states.some(value => value.status === 'downloading'));
  assert.deepEqual(await data.service.install(data.installContext), { started: true });
  assert.equal(data.service.getState().status, 'installing');
  assert.equal(data.launches.length, 1);
  assert.equal(data.launches[0].file, data.cachedInstaller);
  assert.ok(data.launches[0].args.includes('/UPDATEPID=1234'));
  assert.ok(data.launches[0].args.includes('/RELAUNCH'));
  assert.ok(data.launches[0].args.includes(`/DIR=${data.installContext.installDirectory}`));
});

test('a new session verifies and reuses an intact cached installer', async t => {
  const data = await fixture(t);
  assert.equal((await data.service.check()).status, 'ready');
  data.service.dispose();
  const nextSession = data.makeService();
  assert.equal((await nextSession.check()).status, 'ready');
  assert.equal(data.calls.filter(call => call.url === installerURL).length, 1);
  assert.deepEqual(await fs.readFile(data.cachedInstaller), data.payload);
});

test('a corrupted cached installer is replaced with a verified download', async t => {
  const data = await fixture(t);
  await fs.mkdir(path.dirname(data.cachedInstaller), { recursive: true });
  const corrupted = Buffer.from(data.payload);
  corrupted[corrupted.length - 1] ^= 1;
  await fs.writeFile(data.cachedInstaller, corrupted);
  assert.equal((await data.service.check()).status, 'ready');
  assert.equal(data.calls.filter(call => call.url === installerURL).length, 1);
  assert.deepEqual(await fs.readFile(data.cachedInstaller), data.payload);
  assert.equal(data.launches.length, 0);
});

test('an installer with the wrong checksum is rejected and its partial file is removed', async t => {
  const data = await fixture(t);
  const wrong = Buffer.from(data.payload);
  wrong[wrong.length - 1] ^= 1;
  data.network = url => url === installerURL ? new Response(wrong) : data.defaultResponse(url);
  const state = await data.service.check();
  assert.equal(state.status, 'error');
  assert.match(state.error, /checksum/i);
  await assertNoCachedInstaller(data);
});

test('an installer with neither a GitHub digest nor a manifest checksum is not downloaded', async t => {
  const data = await fixture(t);
  delete data.asset.digest;
  data.release.assets = [data.asset];
  const state = await data.service.check();
  assert.equal(state.status, 'error');
  assert.match(state.error, /checksum|SHA-256/i);
  assert.deepEqual(data.calls.map(call => call.url), [releaseURL]);
  await assertNoCachedInstaller(data);
});

test('a manifest checksum must agree with the GitHub asset digest', async t => {
  const data = await fixture(t);
  data.manifest.sha256 = 'a'.repeat(64);
  const state = await data.service.check();
  assert.equal(state.status, 'error');
  assert.match(state.error, /digest|manifest|match/i);
  assert.equal(data.calls.some(call => call.url === installerURL), false);
  await assertNoCachedInstaller(data);
});

test('the manifest must describe the selected installer, version, platform, and size', async t => {
  for (const [field, value] of [['file', 'Other-Setup.exe'], ['version', '0.1.0-alpha.9'], ['platform', 'linux'], ['size', 1]]) {
    await t.test(field, async child => {
      const data = await fixture(child);
      data.manifest[field] = value;
      assert.equal((await data.service.check()).status, 'error');
      assert.equal(data.calls.some(call => call.url === installerURL), false);
      await assertNoCachedInstaller(data);
    });
  }
});

test('unsafe redirect destinations are rejected before a request is sent to them', async t => {
  for (const location of ['https://untrusted.example/installer.exe', 'http://github.com/installer.exe', 'https://user:secret@github.com/installer.exe', 'https://github.com:8443/installer.exe']) {
    await t.test(location.replace('user:secret@', 'credentials@'), async child => {
      const data = await fixture(child);
      data.network = url => url === installerURL ? new Response(null, { status: 302, headers: { location } }) : data.defaultResponse(url);
      const state = await data.service.check();
      assert.equal(state.status, 'error');
      assert.match(state.error, /approved GitHub hosts/i);
      assert.deepEqual(data.calls.map(call => call.url), [releaseURL, manifestURL, installerURL]);
      await assertNoCachedInstaller(data);
    });
  }
});

test('approved GitHub asset redirects work without authorization or cookie headers', async t => {
  const data = await fixture(t);
  const assetURL = 'https://release-assets.githubusercontent.com/github-production-release-asset/example?signature=synthetic-test';
  data.network = url => {
    if (url === installerURL) return new Response(null, { status: 302, headers: { location: assetURL } });
    if (url === assetURL) return new Response(data.payload);
    return data.defaultResponse(url);
  };
  assert.equal((await data.service.check()).status, 'ready');
  assert.equal(data.calls.at(-1).url, assetURL);
  for (const { request } of data.calls) {
    assert.equal(request.redirect, 'manual');
    const names = Object.keys(request.headers).map(name => name.toLowerCase());
    assert.equal(names.includes('authorization'), false);
    assert.equal(names.includes('cookie'), false);
  }
});

test('a declared download size that disagrees with release metadata is rejected', async t => {
  const data = await fixture(t);
  data.network = url => url === installerURL
    ? new Response(data.payload, { headers: { 'content-length': String(data.payload.length + 1) } })
    : data.defaultResponse(url);
  const state = await data.service.check();
  assert.equal(state.status, 'error');
  assert.match(state.error, /size/i);
  await assertNoCachedInstaller(data);
});

test('metadata streams are bounded even when no Content-Length is supplied', async t => {
  const data = await fixture(t);
  data.network = () => new Response(Buffer.alloc(4 * 1024 * 1024 + 1, 0x20));
  const state = await data.service.check();
  assert.equal(state.status, 'error');
  assert.match(state.error, /metadata.*size limit/i);
  assert.equal(data.calls.length, 1);
  await assertNoCachedInstaller(data);
});

test('responses rejected from their headers are cancelled or aborted immediately', async t => {
  for (const kind of ['metadata too large', 'installer size mismatch']) {
    await t.test(kind, async child => {
      const data = await fixture(child);
      let cancelled = false;
      let requestSignal;
      const body = new ReadableStream({ cancel() { cancelled = true; } });
      child.after(() => body.cancel().catch(() => {}));
      const target = kind === 'metadata too large' ? releaseURL : installerURL;
      data.network = (url, request) => {
        if (url !== target) return data.defaultResponse(url);
        requestSignal = request.signal;
        const length = kind === 'metadata too large' ? 4 * 1024 * 1024 + 1 : data.payload.length + 1;
        return new Response(body, { headers: { 'content-length': String(length) } });
      };
      assert.equal((await data.service.check()).status, 'error');
      assert.ok(cancelled || requestSignal.aborted, 'the rejected response must not retain an unread live body');
      await assertNoCachedInstaller(data);
    });
  }
});

test('streamed installers must match their declared byte count even without Content-Length', async t => {
  for (const mode of ['too long', 'truncated']) {
    await t.test(mode, async child => {
      const data = await fixture(child);
      const bytes = mode === 'too long' ? Buffer.concat([data.payload, Buffer.from('extra')]) : data.payload.subarray(0, -1);
      data.network = url => url === installerURL ? new Response(bytes) : data.defaultResponse(url);
      const state = await data.service.check();
      assert.equal(state.status, 'error');
      assert.match(state.error, /size|incomplete/i);
      await assertNoCachedInstaller(data);
    });
  }
});

test('matching checksums do not make a non-executable payload acceptable', async t => {
  const data = await fixture(t, { payload: Buffer.from('<html>this is not a Windows installer</html>') });
  const state = await data.service.check();
  assert.equal(state.status, 'error');
  assert.match(state.error, /Windows executable/i);
  await assertNoCachedInstaller(data);
});

test('a downloaded installer is reverified and rejected if changed before installation', async t => {
  const data = await fixture(t);
  assert.equal((await data.service.check()).status, 'ready');
  const changed = Buffer.from(data.payload);
  changed[changed.length - 1] ^= 1;
  await fs.writeFile(data.cachedInstaller, changed);
  await assert.rejects(data.service.install(data.installContext), /changed after verification/i);
  assert.equal(data.service.getState().status, 'error');
  assert.equal(data.launches.length, 0);
  assert.equal((await data.service.check()).status, 'ready');
  assert.deepEqual(await fs.readFile(data.cachedInstaller), data.payload);
});

test('a failed installer launch reports failure and allows a new verified attempt', async t => {
  const data = await fixture(t);
  assert.equal((await data.service.check()).status, 'ready');
  data.launch = async () => { throw new Error('Synthetic spawn failure'); };
  await assert.rejects(data.service.install(data.installContext), /Synthetic spawn failure/);
  assert.equal(data.service.getState().status, 'error');
  assert.match(data.service.getState().error, /Synthetic spawn failure/);
  data.launch = null;
  assert.equal((await data.service.check()).status, 'ready');
  assert.deepEqual(await data.service.install(data.installContext), { started: true });
  assert.equal(data.launches.length, 2);
});

test('disabled and unconfigured services never fetch or launch installers', async t => {
  for (const options of [{ enabled: false }, { config: {} }]) {
    await t.test(options.enabled === false ? 'disabled' : 'not configured', async child => {
      const data = await fixture(child, { service: options });
      const state = await data.service.check();
      assert.ok(['disabled', 'not-configured'].includes(state.status));
      assert.equal(data.calls.length, 0);
      await assert.rejects(data.service.install(data.installContext));
      assert.equal(data.launches.length, 0);
    });
  }
});

test('turning automatic checks off still permits an explicit manual check', async t => {
  const data = await fixture(t);
  assert.equal(data.service.setAutoCheck(false).autoCheck, false);
  assert.equal(data.calls.length, 0);
  assert.equal((await data.service.check()).status, 'ready');
  assert.equal(data.service.getState().autoCheck, false);
});

test('turning automatic checks off aborts an in-flight network request', async t => {
  const data = await fixture(t);
  let requestSignal;
  data.network = (_url, request) => new Promise((_resolve, reject) => {
    requestSignal = request.signal;
    request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
  });
  const pending = data.service.check();
  assert.equal(data.service.getState().status, 'checking');
  assert.ok(requestSignal);
  data.service.setAutoCheck(false);
  const state = await pending;
  assert.equal(requestSignal.aborted, true);
  assert.equal(state.autoCheck, false);
  assert.notEqual(state.status, 'ready');
  assert.equal(data.calls.length, 1);
  assert.equal(data.launches.length, 0);
});

test('turning automatic checks off between metadata and download cancels pending background work', async t => {
  const data = await fixture(t);
  data.service.on('state', state => {
    if (state.status === 'available' && state.autoCheck) data.service.setAutoCheck(false);
  });
  const state = await data.service.check();
  assert.equal(state.autoCheck, false);
  assert.equal(state.status, 'idle');
  assert.equal(state.error, null);
  assert.equal(data.calls.some(call => call.url === installerURL), false);
  await assertNoCachedInstaller(data);
});

test('concurrent checks share one check and one download', async t => {
  const data = await fixture(t);
  const first = data.service.check();
  const second = data.service.check();
  assert.equal(first, second);
  assert.equal((await first).status, 'ready');
  assert.equal(data.calls.filter(call => call.url === releaseURL).length, 1);
  assert.equal(data.calls.filter(call => call.url === installerURL).length, 1);
});

test('concurrent install requests can launch the installer only once', async t => {
  const data = await fixture(t);
  assert.equal((await data.service.check()).status, 'ready');
  let finishLaunch;
  data.launch = () => new Promise(resolve => { finishLaunch = resolve; });
  const first = data.service.install(data.installContext);
  await assert.rejects(data.service.install(data.installContext), /not ready/i);
  while (!finishLaunch) await new Promise(resolve => setImmediate(resolve));
  assert.equal(data.launches.length, 1);
  finishLaunch();
  assert.deepEqual(await first, { started: true });
  assert.equal(data.launches.length, 1);
});

test('network timeouts also abort a stalled response body', async t => {
  const data = await fixture(t);
  let requestSignal;
  data.network = (_url, request) => {
    requestSignal = request.signal;
    return new Response(new ReadableStream({
      start(controller) {
        request.signal.addEventListener('abort', () => controller.error(request.signal.reason), { once: true });
      }
    }));
  };
  // Keep this test alive while the service's intentionally unreferenced timer runs.
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(data.service.response(releaseURL, 15, response => response.arrayBuffer()), /timed out/i);
    assert.equal(requestSignal.aborted, true);
  } finally {
    clearTimeout(keepAlive);
  }
});
