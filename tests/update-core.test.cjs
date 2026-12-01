'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const core = require('../src/main/update-core.cjs');

const repository = { owner: 'resrge', repo: 'uninstallr' };
const version = '0.1.0-alpha.2';
const filename = `Uninstallr-${version}-Setup-x64.exe`;
const asset = { name: filename, state: 'uploaded', size: 123456 };
const checksum = 'a1'.repeat(32);
const release = (tag, overrides = {}) => ({ tag_name: tag, draft: false, prerelease: tag.includes('-'), published_at: '2026-11-30T12:00:00Z', assets: [], ...overrides });
const manifest = overrides => ({ schemaVersion: 1, version, platform: 'win32', arch: 'x64', file: filename, sha256: checksum, size: asset.size, ...overrides });

test('version parsing preserves prerelease/build identities and strips one v prefix', () => {
  assert.deepEqual(core.parseVersion('v1.2.3-alpha.10+build.007'), {
    version: '1.2.3-alpha.10+build.007', major: 1, minor: 2, patch: 3,
    prerelease: ['alpha', '10'], build: ['build', '007']
  });
  for (const bad of ['', ' 1.2.3', '1.2.3\n', 'V1.2.3', 'vv1.2.3', '1.2', '01.2.3', '1.02.3', '1.2.03', '1.2.3-alpha.01', '1.2.3-', '1.2.3+a..b', '1.2.3_alpha', '9007199254740992.0.0', '1.2.3-alpha.9007199254740992', `1.2.3+${'x'.repeat(129)}`, null, 123]) {
    assert.throws(() => core.parseVersion(bad), `must reject ${JSON.stringify(bad)}`);
  }
});

test('semantic precedence prevents lexical prerelease mistakes and ignores build metadata', () => {
  const ordered = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0'];
  for (let i = 1; i < ordered.length; i++) {
    assert.equal(core.compareVersions(ordered[i - 1], ordered[i]), -1);
    assert.equal(core.compareVersions(ordered[i], ordered[i - 1]), 1);
  }
  assert.equal(core.compareVersions('0.1.0-alpha.10', '0.1.0-alpha.9'), 1);
  assert.equal(core.compareVersions('1.2.3+first', '1.2.3+second'), 0);
  assert.equal(core.compareVersions('v1.2.3', '1.2.3'), 0);
  assert.equal(core.compareVersions('1.0.0-A', '1.0.0-a'), -1);
});

test('repository parsing supports documented GitHub remotes only', () => {
  for (const good of ['resrge/uninstallr', 'github:resrge/uninstallr', 'https://github.com/resrge/uninstallr', 'https://github.com/resrge/uninstallr.git', 'git@github.com:resrge/uninstallr.git', 'ssh://git@github.com/resrge/uninstallr.git']) {
    assert.deepEqual(core.parseRepository(good), repository);
  }
  assert.equal(core.parseRepository('  '), null);
  assert.equal(core.parseRepository(null), null);
  assert.deepEqual(core.parseRepository('Example-Org/.github'), { owner: 'Example-Org', repo: '.github' });
  for (const bad of ['http://github.com/resrge/uninstallr', 'https://github.com:443/resrge/uninstallr', 'https://token@github.com/resrge/uninstallr', 'https://github.com.evil.test/resrge/uninstallr', 'https://github.com/resrge/uninstallr/tree/main', 'https://github.com/resrge/uninstallr?x=1', 'https://github.com/resrge/uninstallr#main', 'ssh://user@github.com/resrge/uninstallr', 'git@other.test:resrge/uninstallr.git', 'resrge/..', 'resrge/.', 'resrge/.git', '-owner/repo', 'owner-/repo', 'bad--owner/repo', 'owner_name/repo', 'owner/repo\\other', 'owner/%2e%2e', 'x'.repeat(40) + '/repo', 'owner/' + 'x'.repeat(101), {}]) {
    assert.throws(() => core.parseRepository(bad), `must reject ${JSON.stringify(bad)}`);
  }
});

test('update configuration resolves auto channel and rejects incomplete identities', () => {
  assert.deepEqual(core.validateUpdateConfig({ ...repository, channel: 'auto' }, '0.1.0-alpha.1'), { ...repository, channel: 'preview' });
  assert.deepEqual(core.validateUpdateConfig(repository, '1.0.0'), { ...repository, channel: 'stable' });
  assert.deepEqual(core.validateUpdateConfig({ ...repository, channel: 'stable' }, '1.0.0-alpha.1'), { ...repository, channel: 'stable' });
  assert.equal(core.validateUpdateConfig({ owner: '', repo: '', channel: 'auto' }, '1.0.0'), null);
  assert.equal(core.validateUpdateConfig(undefined, '1.0.0'), null);
  for (const config of [{ owner: 'resrge' }, { repo: 'uninstallr' }, { ...repository, channel: 'beta' }, { ...repository, url: 'https://elsewhere.invalid' }, { owner: {}, repo: 'uninstallr' }, []]) {
    assert.throws(() => core.validateUpdateConfig(config, '1.0.0'));
  }
});

test('release selection uses version precedence, publication state, and channel', () => {
  const list = [
    release('v0.1.0-alpha.9'), release('v0.1.0-alpha.10'),
    release('v9.0.0', { draft: true }), release('v8.0.0', { published_at: null }),
    release('release-latest'), release('v0.1.0-alpha.01'), release('v0.1.0-alpha.2')
  ];
  const selected = core.selectRelease(list, '0.1.0-alpha.1', 'preview');
  assert.equal(selected.version, '0.1.0-alpha.10');
  assert.equal(selected.release, list[1]);
  assert.equal(core.selectRelease(list, '0.1.0-alpha.10', 'preview'), null);
  assert.equal(core.selectRelease(list, '0.1.0-alpha.1', 'stable'), null);
  const stable = release('v0.1.0');
  assert.equal(core.selectRelease([...list, stable], '0.1.0-alpha.10', 'stable').release, stable);
  assert.equal(core.selectRelease([release('v2.0.0-alpha.1', { prerelease: false }), release('v1.5.0', { prerelease: true }), release('v1.4.0')], '1.0.0', 'stable').version, '1.4.0');
  assert.equal(core.selectRelease([release('v1.0.0+new')], '1.0.0+old', 'preview'), null);
  assert.throws(() => core.selectRelease({}, '1.0.0', 'stable'));
  assert.throws(() => core.selectRelease([], '1.0.0', 'auto'));
});

test('installer selection refuses duplicate, incomplete, oversized, and wrong-version files', () => {
  assert.equal(core.selectInstallerAsset({ assets: [asset, { name: 'latest.json' }] }, version), asset);
  for (const assets of [[], [asset, { ...asset }], [{ ...asset, state: 'new' }], [{ ...asset, size: 0 }], [{ ...asset, size: -1 }], [{ ...asset, size: 1.5 }], [{ ...asset, size: 1024 ** 3 + 1 }], [{ ...asset, name: 'Uninstallr-0.1.0-alpha.1-Setup-x64.exe' }]]) {
    assert.throws(() => core.selectInstallerAsset({ assets }, version));
  }
  assert.equal(core.selectInstallerAsset({ assets: [{ ...asset, size: 1024 ** 3 }] }, version).size, 1024 ** 3);
});

test('asset URL validation binds repository, tag and filename before URL normalization', () => {
  const tag = 'v' + version;
  const url = `https://github.com/resrge/uninstallr/releases/download/${tag}/${filename}`;
  assert.equal(core.validateReleaseAssetURL(url, repository, tag, filename), url);
  assert.equal(core.validateReleaseAssetURL(url.replace('/resrge/', '/RESRGE/'), repository, tag, filename).includes('/RESRGE/'), true);
  assert.equal(core.validateReleaseAssetURL(url.replace('/resrge/', '/%72esrge/'), repository, tag, filename).includes('/%72esrge/'), true);
  for (const bad of [
    url.replace('https:', 'http:'), url.replace('github.com', 'github.com:443'),
    url.replace('github.com', 'token@github.com'), url.replace('github.com', 'github.com.evil.test'),
    url.replace('/resrge/', '/someone-else/'), url.replace('/uninstallr/', '/different/'),
    url.replace('/download/', '/releases/'), url.replace(tag, 'v9.9.9'),
    url + '?download=1', url + '?', url + '#', url + '/',
    url.replace('/releases/', '/extra/../releases/'), url.replace('/releases/', '/extra/%2e%2e/releases/'),
    url.replace('/resrge/', '/resrge%2funinstallr/'), url.replace('/resrge/', '/%252e%252e/'),
    url.replace('/resrge/', '/resrge\\/'), url.replace('/resrge/', '/%zz/'),
    url.replace(filename, 'other.exe'), url.replace('/resrge/', '/resrge%00/'),
    ' ' + url, url + '\n'
  ]) assert.throws(() => core.validateReleaseAssetURL(bad, repository, tag, filename), `must reject ${bad}`);
  assert.throws(() => core.validateReleaseAssetURL(url, repository, '..', filename));
  assert.throws(() => core.validateReleaseAssetURL(url, repository, tag, '../installer.exe'));
});

test('SHA-256 normalization accepts only the expected digest representation', () => {
  assert.equal(core.normalizeSha256(checksum.toUpperCase()), checksum);
  assert.equal(core.normalizeSha256('sha256:' + checksum), checksum);
  for (const empty of ['', ' ', undefined, null]) assert.equal(core.normalizeSha256(empty), null);
  for (const bad of ['sha1:' + checksum, 'x'.repeat(64), checksum.slice(1), checksum + ' file.exe', 123, {}]) assert.throws(() => core.normalizeSha256(bad));
});

test('manifest validation binds checksum to exact installer version, platform, name, and size', () => {
  assert.equal(core.validateManifest(manifest(), { version, asset }), checksum);
  for (const overrides of [{ schemaVersion: '1' }, { schemaVersion: 2 }, { version: 'v' + version }, { version: '0.1.0-alpha.1' }, { platform: 'linux' }, { arch: 'arm64' }, { file: '../installer.exe' }, { size: asset.size + 1 }, { size: String(asset.size) }, { sha256: '' }, { sha256: 'bad' }]) {
    assert.throws(() => core.validateManifest(manifest(overrides), { version, asset }));
  }
  assert.throws(() => core.validateManifest(null, { version, asset }));
  assert.throws(() => core.validateManifest(manifest(), { version, asset: { ...asset, name: 'other.exe' } }));
});

test('Windows resource versions are bounded and use the numeric prerelease suffix', () => {
  assert.equal(core.windowsVersion('0.1.0-alpha.1'), '0.1.0.1');
  assert.equal(core.windowsVersion('1.2.3-rc.10+build.9'), '1.2.3.10');
  assert.equal(core.windowsVersion('1.2.3-preview'), '1.2.3.0');
  assert.equal(core.windowsVersion('v1.2.3'), '1.2.3.0');
  assert.equal(core.windowsVersion('65535.65535.65535-alpha.65535'), '65535.65535.65535.65535');
  assert.throws(() => core.windowsVersion('65536.0.0'));
  assert.throws(() => core.windowsVersion('1.2.3-alpha.65536'));
});
