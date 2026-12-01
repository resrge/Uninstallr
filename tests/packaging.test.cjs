'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { createPackagerOptions } = require('../scripts/build-win.cjs');
const manifest = require('../package.json');

// Exercise the pinned, installed Packager's resolver rather than a copy of its
// validation rules. Its public API would also download/package Electron.
const inferPath = path.join(path.dirname(require.resolve('@electron/packager')), 'infer.js');
const resolver = import(pathToFileURL(inferPath).href);

async function assertMetadataResolves(packageJson, expectedCompany, directory) {
  const options = createPackagerOptions(packageJson);
  assert.equal(options.win32metadata.CompanyName, expectedCompany);
  assert.ok(options.win32metadata.CompanyName.trim());
  const { getMetadataFromPackageJSON } = await resolver;
  const inferred = await getMetadataFromPackageJSON(['win32'], options, directory || options.dir);
  assert.deepEqual(inferred, {}, 'all required Windows metadata must be supplied explicitly');
  return options;
}

test('the current manifest produces complete Windows metadata accepted by the installed Packager', async () => {
  const options = createPackagerOptions(manifest);
  await assertMetadataResolves(manifest, options.win32metadata.CompanyName);
  assert.equal(options.appVersion, manifest.version);
  assert.equal(options.electronVersion, manifest.devDependencies.electron);
});

test('missing and blank authors resolve without requiring an author in package.json', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'uninstallr-packager-metadata-'));
  try {
    const { author: _author, ...withoutAuthor } = manifest;
    await fs.writeFile(path.join(directory, 'package.json'), JSON.stringify(withoutAuthor));
    // Production options must resolve on their own, regardless of metadata in
    // any package.json belonging to a user's ancestor directory.
    await assertMetadataResolves(withoutAuthor, 'Uninstallr', directory);
    for (const author of ['', ' \t\n ', {}, { name: '' }, { name: '  ' }, '<dev@example.invalid> (https://example.invalid)']) {
      await assertMetadataResolves({ ...withoutAuthor, author }, 'Uninstallr', directory);
    }
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test('custom npm author names become CompanyName without contact details', async () => {
  for (const [author, expected] of [
    ['resrge', 'resrge'],
    ['  Example Developer <dev@example.invalid> (https://example.invalid)  ', 'Example Developer'],
    [{ name: 'Example Studio', email: 'dev@example.invalid', url: 'https://example.invalid' }, 'Example Studio'],
    [{ name: '  Example\nStudio <dev@example.invalid>  ' }, 'Example Studio'],
  ]) {
    await assertMetadataResolves({ ...manifest, author }, expected);
  }
});
