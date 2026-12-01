'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { parseRepository, validateUpdateConfig } = require('../src/main/update-core.cjs');

const root = path.resolve(__dirname, '..');
const args = process.argv.slice(2);

try {
  let repository;
  let channel = 'auto';
  if (args[0] === '--from-origin' && args.length <= 2) {
    const result = spawnSync('git', ['config', '--get', 'remote.origin.url'], { cwd: root, encoding: 'utf8', shell: false, windowsHide: true });
    if (result.error || result.status !== 0) throw new Error('The project has no readable origin remote. Add a GitHub origin or provide OWNER and REPOSITORY.');
    repository = parseRepository(result.stdout.trim());
    channel = args[1] || channel;
  } else if (args.length >= 2 && args.length <= 3 && !args[0].startsWith('-')) {
    repository = parseRepository(`${args[0]}/${args[1]}`);
    channel = args[2] || channel;
  } else {
    throw new Error('Usage: npm run configure:updates -- OWNER REPOSITORY [auto|stable|preview]\n   or: npm run configure:updates -- --from-origin [auto|stable|preview]');
  }
  if (!repository) throw new Error('Provide a GitHub owner and repository.');
  const filename = path.join(root, 'package.json');
  const pkg = JSON.parse(fs.readFileSync(filename, 'utf8'));
  const updates = { ...repository, channel };
  const resolved = validateUpdateConfig(updates, pkg.version);
  pkg.updates = updates;
  fs.writeFileSync(filename, JSON.stringify(pkg, null, 2) + '\n');
  console.log(`Update repository: ${repository.owner}/${repository.repo}`);
  console.log(`Channel: ${channel} (${resolved.channel} for version ${pkg.version})`);
  console.log('The packaged app reads public GitHub Releases from this repository. No repository was created or published.');
  console.log('Commit package.json with your source, then run build-installer.cmd.');
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
