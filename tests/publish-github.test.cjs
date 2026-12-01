'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { Publisher, hashFile, parseArguments } = require('../scripts/publish-github.cjs');

const VERSION = '0.1.0-alpha.1';
const SLUG = 'resrge/Uninstallr';
const REMOTE_URL = `https://github.com/${SLUG}.git`;
const success = value => ({ status: 0, stdout: typeof value === 'string' ? value : JSON.stringify(value), stderr: '' });
const failure = (message, status = 1) => ({ status, stdout: '', stderr: message });

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'uninstallr-publish-test-'));
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  const root = path.join(directory, 'source');
  const remote = path.join(directory, 'github.git');
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, '.gitignore'), 'build/\ndist/\nnode_modules/\n.env\n');
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'uninstallr', version: VERSION,
    author: 'resrge', updates: { owner: 'resrge', repo: 'Uninstallr', channel: 'auto' } }) + '\n');
  fs.writeFileSync(path.join(root, 'README.md'), 'Uninstallr test source\n');
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(directory, 'gitconfig'),
    GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_AUTHOR_NAME',
    'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) delete env[name];
  const git = (args, cwd = root) => {
    const result = spawnSync(process.platform === 'win32' ? 'git.exe' : 'git', args, { cwd, env, encoding: 'utf8', shell: false });
    if (result.status !== 0) throw new Error(`Test Git failed: ${args.join(' ')}\n${result.stderr}`);
    return result.stdout.trim();
  };
  const state = { repository: false, isPrivate: false, account: 'resrge', releases: [], commands: [], writes: [],
    uploads: [], failUploadAt: 0, failLookup: false, failAfterPublication: false };
  const run = (command, args, options) => {
    state.commands.push([command, [...args]]);
    if (/^git(?:\.exe)?$/.test(command)) {
      const network = args.includes('push') || args.includes('ls-remote') && !args.includes('--get-url');
      if (args.includes('push')) state.writes.push('git push');
      // All Git reads, commits, tags, and pushes are real. Only the destination is
      // redirected to an isolated local bare repository; no credentials/network.
      const actual = network ? args.map(arg => arg === REMOTE_URL ? remote : arg) : args;
      return spawnSync(command, actual, { cwd: options.cwd, env, encoding: 'utf8', shell: false });
    }
    assert.match(command, /^gh(?:\.exe)?$/);
    if (args[0] === 'api') {
      assert.deepEqual(args.slice(1, 3), ['--hostname', 'github.com']);
      const endpoint = args[3];
      if (endpoint === 'user') return success({ login: state.account, id: 12345 });
      if (endpoint === `repos/${SLUG}`) {
        if (state.failLookup) return failure('gh: API rate limit exceeded (HTTP 403)');
        if (!state.repository) return { ...failure('gh: Not Found (HTTP 404)'), stdout: JSON.stringify({ status: '404' }) };
        return success({ full_name: SLUG, private: state.isPrivate, permissions: { push: true }, archived: false });
      }
      if (endpoint === `repos/${SLUG}/releases?per_page=100`) {
        assert.deepEqual(args.slice(4), ['--paginate', '--slurp']);
        if (state.failAfterPublication && state.releases.some(release => !release.draft)) {
          state.failAfterPublication = false;
          return failure('Simulated lost confirmation after publication');
        }
        return success([state.releases]);
      }
      assert.fail(`Unexpected API: ${endpoint}`);
    }
    const value = flag => args[args.indexOf(flag) + 1];
    if (args[0] === 'repo' && args[1] === 'create') {
      assert.equal(args[2], SLUG);
      assert.ok(args.includes('--public'));
      state.writes.push('repo create');
      git(['init', '--bare', '--initial-branch=main', remote]);
      state.repository = true;
      return success(`https://github.com/${SLUG}`);
    }
    if (args[0] === 'release') {
      assert.equal(value('--repo'), `github.com/${SLUG}`);
      const tag = args[2];
      if (args[1] === 'create') {
        assert.ok(args.includes('--draft'));
        assert.ok(args.includes('--verify-tag'));
        state.writes.push('release create draft');
        // GitHub can return a branch hint after an existing tag is selected.
        // The tag's Git object, not this hint, identifies the release commit.
        const release = { id: 1, tag_name: tag, draft: true, prerelease: args.includes('--prerelease'),
          target_commitish: 'main', body: fs.readFileSync(value('--notes-file'), 'utf8'), assets: [] };
        state.releases.push(release);
        state.onDraftCreated?.(release, value('--target'));
        return success('https://github.com/resrge/Uninstallr/releases/tag/' + tag);
      }
      const release = state.releases.find(item => item.tag_name === tag);
      assert.ok(release);
      if (args[1] === 'upload') {
        assert.equal(release.draft, true);
        assert.ok(!args.includes('--clobber'));
        state.writes.push('release upload');
        state.uploads.push(path.basename(args[3]));
        if (state.failUploadAt === state.uploads.length) return failure('Simulated upload connection failure');
        const filename = args[3];
        release.assets.push({ name: path.basename(filename), state: 'uploaded', size: fs.statSync(filename).size,
          digest: `sha256:${hashFile(filename)}` });
        return success('');
      }
      if (args[1] === 'edit') {
        assert.equal(release.assets.length, 3, 'All assets must precede publication');
        assert.ok(args.includes('--draft=false'));
        assert.ok(args.includes('--prerelease=true'));
        assert.ok(args.includes('--latest=false'));
        state.writes.push('release publish');
        release.draft = false;
        return success('');
      }
    }
    assert.fail(`Unexpected command: ${command} ${args.join(' ')}`);
  };
  const publisher = new Publisher({ root, run, log() {} });
  const artifacts = () => {
    const output = path.join(root, 'dist', 'installer');
    fs.mkdirSync(output, { recursive: true });
    const name = `Uninstallr-${VERSION}-Setup-x64.exe`;
    const filename = path.join(output, name);
    // Format fixture only; no Windows binary is built or executed by these tests.
    fs.writeFileSync(filename, Buffer.from('MZ\0Uninstallr installer test fixture'));
    const sha256 = hashFile(filename);
    fs.writeFileSync(`${filename}.sha256`, `${sha256}  ${name}\r\n`);
    fs.writeFileSync(path.join(output, 'latest.json'), JSON.stringify({ schemaVersion: 1, version: VERSION,
      platform: 'win32', arch: 'x64', file: name, size: fs.statSync(filename).size, sha256 }) + '\n');
    return filename;
  };
  const ready = () => { publisher.prepare(); const filename = artifacts(); publisher.recordBuild(); return filename; };
  return { root, remote, directory, git, state, publisher, artifacts, ready };
}

test('fresh project publishes all assets with a branch-valued GitHub target hint and verified Git tag', t => {
  const f = fixture(t);
  f.publisher.prepare();
  assert.deepEqual(f.state.writes, []);
  assert.ok(fs.existsSync(path.join(f.root, '.git')));
  f.artifacts();
  f.publisher.recordBuild();
  const result = f.publisher.publish();
  assert.equal(result.tag, `v${VERSION}`);
  assert.equal(f.git(['--git-dir', f.remote, 'rev-parse', 'refs/heads/main']), result.commit);
  assert.equal(f.git(['--git-dir', f.remote, 'rev-parse', `refs/tags/v${VERSION}`]), result.commit);
  const push = f.state.commands.find(([command, args]) => command.startsWith('git') && args.includes('push'))[1];
  assert.ok(push.includes(`${result.commit}:refs/heads/main`));
  assert.ok(push.includes(`${result.commit}:refs/tags/v${VERSION}`));
  assert.equal(f.git(['config', '--local', 'user.email']), '12345+resrge@users.noreply.github.com');
  const published = f.git(['--git-dir', f.remote, 'ls-tree', '-r', '--name-only', 'HEAD']);
  assert.match(published, /README\.md/);
  assert.doesNotMatch(published, /dist\/|build\//);
  assert.deepEqual(f.state.writes, ['repo create', 'git push', 'release create draft',
    'release upload', 'release upload', 'release upload', 'release publish']);
  assert.equal(f.state.releases[0].draft, false);
  assert.equal(f.state.releases[0].target_commitish, 'main');
});

test('remote tag mismatch stops uploads even when the target hint echoes the expected commit SHA', t => {
  const f = fixture(t);
  f.ready();
  f.state.onDraftCreated = (release, expectedCommit) => {
    release.target_commitish = expectedCommit;
    const tree = f.git(['--git-dir', f.remote, 'rev-parse', `${expectedCommit}^{tree}`]);
    const wrongCommit = f.git(['-c', 'user.name=Fixture Author', '-c', 'user.email=fixture@example.test',
      '--git-dir', f.remote, 'commit-tree', tree, '-p', expectedCommit, '-m', 'Different tag target']);
    f.git(['--git-dir', f.remote, 'update-ref', `refs/tags/v${VERSION}`, wrongCommit]);
  };
  assert.throws(() => f.publisher.publish(), /Remote tag commit mismatch/);
  assert.deepEqual(f.state.uploads, []);
  assert.equal(f.state.releases[0].draft, true);
  assert.ok(!f.state.writes.includes('release publish'));
});

test('missing authoritative remote tag stops release publication', t => {
  const f = fixture(t);
  f.ready();
  f.state.onDraftCreated = () => f.git(['--git-dir', f.remote, 'update-ref', '-d', `refs/tags/v${VERSION}`]);
  assert.throws(() => f.publisher.publish(), /remote tag .* is missing/);
  assert.deepEqual(f.state.uploads, []);
  assert.equal(f.state.releases[0].draft, true);
});

test('release metadata diagnostics identify the mismatched channel', t => {
  const f = fixture(t);
  f.ready();
  f.state.onDraftCreated = release => { release.prerelease = false; };
  assert.throws(() => f.publisher.publish(), /Release channel mismatch.*expected prerelease=true, received false/);
  assert.deepEqual(f.state.uploads, []);
});

test('release metadata diagnostics identify a missing build marker', t => {
  const f = fixture(t);
  f.ready();
  f.state.onDraftCreated = release => { release.body = 'An unrelated draft'; };
  assert.throws(() => f.publisher.publish(), /Release build marker mismatch/);
  assert.deepEqual(f.state.uploads, []);
});

test('release lookup failure is reported separately from a conflicting build', t => {
  const f = fixture(t);
  f.ready();
  f.state.onDraftCreated = () => { f.state.releases.length = 0; };
  assert.throws(() => f.publisher.publish(), /GitHub did not return release.*no version change is required/);
  assert.deepEqual(f.state.uploads, []);
});

test('replacing only the verifier can resume the prior failure without changing source, receipt, or commit', t => {
  const f = fixture(t);
  f.ready();
  const receiptBefore = fs.readFileSync(f.publisher.receiptPath);
  const correctedVerifier = f.publisher.verifyDraft;
  // Reproduce the earlier invalid equality check while leaving the production
  // build receipt, Git flow, artifact validation, and publication flow intact.
  f.publisher.verifyDraft = function (release, info, ...args) {
    if (release.target_commitish !== info.commit) throw new Error('Legacy target_commitish equality rejected this draft');
    return correctedVerifier.call(this, release, info, ...args);
  };
  assert.throws(() => f.publisher.publish(), /Legacy target_commitish equality/);
  assert.deepEqual(f.state.uploads, []);
  const originalCommit = f.git(['rev-parse', 'HEAD']);
  const originalFingerprint = f.publisher.sourceFingerprint();
  f.publisher.verifyDraft = correctedVerifier;
  assert.equal(f.publisher.publish().commit, originalCommit);
  assert.deepEqual(f.publisher.sourceFingerprint(), originalFingerprint);
  assert.deepEqual(fs.readFileSync(f.publisher.receiptPath), receiptBefore);
  assert.equal(f.git(['status', '--porcelain']), '');
  assert.equal(f.state.releases.length, 1);
  assert.equal(f.state.releases[0].draft, false);
});

test('account mismatch stops before repository initialization or remote writes', t => {
  const f = fixture(t);
  f.state.account = 'someone-else';
  assert.throws(() => f.publisher.prepare(), /signed in as resrge/);
  assert.deepEqual(f.state.writes, []);
  assert.equal(fs.existsSync(path.join(f.root, '.git')), false);
});

test('origin targeting another repository is rejected without changing it', t => {
  const f = fixture(t);
  f.git(['init', '--initial-branch=main']);
  f.git(['remote', 'add', 'origin', 'https://github.com/resrge/OtherProject.git']);
  assert.throws(() => f.publisher.prepare(), /origin fetch\/push destination/);
  assert.equal(f.git(['remote', 'get-url', 'origin']), 'https://github.com/resrge/OtherProject.git');
  assert.deepEqual(f.state.writes, []);
});

test('a second origin push URL is rejected', t => {
  const f = fixture(t);
  f.git(['init', '--initial-branch=main']);
  f.git(['remote', 'add', 'origin', REMOTE_URL]);
  f.git(['remote', 'set-url', '--add', '--push', 'origin', REMOTE_URL]);
  f.git(['remote', 'set-url', '--add', '--push', 'origin', 'https://github.com/resrge/Other.git']);
  assert.throws(() => f.publisher.prepare(), /origin fetch\/push destination/);
  assert.deepEqual(f.state.writes, []);
});

test('a relative filesystem origin cannot masquerade as a GitHub URL', t => {
  const f = fixture(t);
  f.git(['init', '--initial-branch=main']);
  f.git(['remote', 'add', 'origin', 'resrge/Uninstallr']);
  assert.throws(() => f.publisher.prepare(), /origin fetch\/push destination/);
  assert.deepEqual(f.state.writes, []);
});

test('a Git push URL rewrite to a different host is rejected', t => {
  const f = fixture(t);
  f.git(['init', '--initial-branch=main']);
  f.git(['config', 'url.https://example.invalid/.pushInsteadOf', 'https://github.com/']);
  assert.throws(() => f.publisher.prepare(), /push URL rewrite redirects/);
  assert.deepEqual(f.state.writes, []);
});

test('an API failure is not mistaken for a missing repository', t => {
  const f = fixture(t);
  f.state.failLookup = true;
  assert.throws(() => f.publisher.prepare(), /HTTP 403/);
  assert.deepEqual(f.state.writes, []);
});

test('an existing private repository is not made public', t => {
  const f = fixture(t);
  f.state.repository = true;
  f.state.isPrivate = true;
  assert.throws(() => f.publisher.prepare(), /requires a public repository/);
  assert.deepEqual(f.state.writes, []);
});

test('existing output files without a successful receipt cannot be published', t => {
  const f = fixture(t);
  f.publisher.prepare();
  f.artifacts();
  const calls = f.state.commands.length;
  assert.throws(() => f.publisher.publish(), /No successful build receipt/);
  assert.ok(f.state.commands.slice(calls).every(([command]) => !command.startsWith('gh')));
  assert.deepEqual(f.state.writes, []);
});

test('source edits during a build prevent its successful receipt', t => {
  const f = fixture(t);
  f.publisher.prepare();
  f.artifacts();
  fs.appendFileSync(path.join(f.root, 'README.md'), 'Changed while compiling\n');
  assert.throws(() => f.publisher.recordBuild(), /source or update configuration changed/);
  assert.equal(fs.existsSync(f.publisher.receiptPath), false);
});

test('force-tracked Cargo output is refused while ignored helper target files leave the source fingerprint unchanged', t => {
  const f = fixture(t);
  fs.appendFileSync(path.join(f.root, '.gitignore'), 'target/\n');
  f.publisher.prepare();
  const before = f.publisher.sourceFingerprint();
  const generated = path.join(f.root, 'helper', 'target', 'debug', 'uninstallr-helper.exe');
  fs.mkdirSync(path.dirname(generated), { recursive: true });
  fs.writeFileSync(generated, 'generated Cargo output fixture');
  assert.deepEqual(f.publisher.sourceFingerprint(), before);
  f.git(['add', '--force', 'helper/target/debug/uninstallr-helper.exe']);
  assert.throws(() => f.publisher.recordBuild(), /Generated output .* tracked by Git/);
  assert.throws(() => f.publisher.prepare(), /Generated output .* tracked by Git/);
  assert.equal(fs.existsSync(f.publisher.receiptPath), false);
  assert.equal(fs.readFileSync(generated, 'utf8'), 'generated Cargo output fixture');
  assert.deepEqual(f.state.writes, []);
});

test('source edits after a successful build prevent publish-only before GitHub calls', t => {
  const f = fixture(t);
  f.ready();
  fs.appendFileSync(path.join(f.root, 'README.md'), 'Changed after building\n');
  const calls = f.state.commands.length;
  assert.throws(() => f.publisher.publish(), /source or update configuration changed/);
  assert.ok(f.state.commands.slice(calls).every(([command]) => !command.startsWith('gh')));
  assert.deepEqual(f.state.writes, []);
});

test('installer tampering is caught before GitHub calls', t => {
  const f = fixture(t);
  const filename = f.ready();
  fs.appendFileSync(filename, 'tampering');
  const calls = f.state.commands.length;
  assert.throws(() => f.publisher.publish(), /checksum does not match/);
  assert.ok(f.state.commands.slice(calls).every(([command]) => !command.startsWith('gh')));
  assert.deepEqual(f.state.writes, []);
});

test('invalid executable and mismatched manifest are rejected by the completed-build check', t => {
  const f = fixture(t);
  f.publisher.prepare();
  const filename = f.artifacts();
  fs.writeFileSync(filename, 'not a Windows executable');
  assert.throws(() => f.publisher.recordBuild(), /Windows executable header/);
  f.artifacts();
  fs.writeFileSync(path.join(f.root, 'dist', 'installer', 'latest.json'), JSON.stringify({ version: '9.9.9' }));
  assert.throws(() => f.publisher.recordBuild(), /latest\.json does not match/);
  assert.deepEqual(f.state.writes, []);
});

test('starting another build invalidates the old successful-build receipt', t => {
  const f = fixture(t);
  f.ready();
  assert.ok(fs.existsSync(f.publisher.receiptPath));
  f.publisher.prepare();
  assert.equal(fs.existsSync(f.publisher.receiptPath), false);
  assert.throws(() => f.publisher.publish(), /No successful build receipt/);
});

test('upload failure leaves a draft, and retry resumes only missing matching assets', t => {
  const f = fixture(t);
  f.ready();
  f.state.failUploadAt = 2;
  assert.throws(() => f.publisher.publish(), /upload connection failure/);
  assert.equal(f.state.releases[0].draft, true);
  assert.equal(f.state.releases[0].assets.length, 1);
  assert.ok(!f.state.writes.includes('release publish'));
  const commit = f.git(['rev-parse', 'HEAD']);
  f.publisher.publish();
  assert.equal(f.git(['rev-parse', 'HEAD']), commit);
  assert.equal(f.state.releases[0].draft, false);
  assert.equal(f.state.uploads.filter(name => name.endsWith('.exe')).length, 1);
  assert.equal(f.state.writes.filter(name => name === 'repo create').length, 1);
  assert.equal(f.state.writes.filter(name => name === 'release create draft').length, 1);
});

test('conflicting draft asset cannot be overwritten or published on retry', t => {
  const f = fixture(t);
  f.ready();
  f.state.failUploadAt = 2;
  assert.throws(() => f.publisher.publish(), /upload connection failure/);
  f.state.releases[0].assets[0].digest = `sha256:${'0'.repeat(64)}`;
  const writes = f.state.writes.length;
  assert.throws(() => f.publisher.publish(), /Release asset SHA-256 mismatch/);
  assert.equal(f.state.writes.length, writes);
  assert.equal(f.state.releases[0].draft, true);
});

test('published version is not rebuilt or overwritten, and its receipt survives preflight refusal', t => {
  const f = fixture(t);
  f.ready();
  f.publisher.publish();
  const writes = f.state.writes.length;
  assert.throws(() => f.publisher.prepare(), /already published/);
  assert.equal(f.publisher.publish().alreadyPublished, true);
  assert.equal(f.state.writes.length, writes);
  assert.ok(fs.existsSync(f.publisher.receiptPath));
});

test('lost final confirmation can recognize an already published exact build without writes', t => {
  const f = fixture(t);
  f.ready();
  f.state.failAfterPublication = true;
  assert.throws(() => f.publisher.publish(), /lost confirmation after publication/);
  assert.equal(f.state.releases[0].draft, false);
  const writes = f.state.writes.length;
  assert.equal(f.publisher.publish().alreadyPublished, true);
  assert.equal(f.state.writes.length, writes);
});

test('publish retry refuses an already published release whose assets differ', t => {
  const f = fixture(t);
  f.ready();
  f.publisher.publish();
  f.state.releases[0].assets[0].digest = `sha256:${'0'.repeat(64)}`;
  const writes = f.state.writes.length;
  assert.throws(() => f.publisher.publish(), /Release asset SHA-256 mismatch/);
  assert.equal(f.state.writes.length, writes);
});

test('an existing version tag cannot be moved to newly committed source', t => {
  const f = fixture(t);
  f.publisher.prepare();
  f.git(['config', 'user.name', 'Existing Author']);
  f.git(['config', 'user.email', 'existing@example.test']);
  f.git(['add', '.']);
  f.git(['commit', '-m', 'Existing source']);
  f.git(['tag', `v${VERSION}`]);
  fs.appendFileSync(path.join(f.root, 'README.md'), 'New source with reused version\n');
  f.ready();
  assert.throws(() => f.publisher.publish(), /already has a tag or draft/);
  assert.deepEqual(f.state.writes, []);
  assert.equal(f.git(['config', 'user.email']), 'existing@example.test');
});

test('a nested project never initializes or stages its parent repository', t => {
  const f = fixture(t);
  f.git(['init', '--initial-branch=main', f.directory]);
  assert.throws(() => f.publisher.prepare(), /inside another Git repository/);
  assert.equal(fs.existsSync(path.join(f.root, '.git')), false);
  assert.equal(f.git(['status', '--porcelain'], f.directory).startsWith('??'), true);
  assert.deepEqual(f.state.writes, []);
});

test('non-fast-forward source push is rejected atomically without a published release', t => {
  const f = fixture(t);
  f.ready();
  f.git(['config', 'user.name', 'Existing Author']);
  f.git(['config', 'user.email', 'existing@example.test']);
  f.git(['add', '.']);
  f.git(['commit', '-m', 'Initial shared source']);
  f.git(['init', '--bare', '--initial-branch=main', f.remote]);
  f.git(['push', f.remote, 'HEAD:refs/heads/main']);
  f.state.repository = true;
  const other = path.join(f.directory, 'other');
  f.git(['clone', f.remote, other]);
  f.git(['config', 'user.name', 'Other Author'], other);
  f.git(['config', 'user.email', 'other@example.test'], other);
  fs.writeFileSync(path.join(other, 'remote-change.txt'), 'An independent remote commit\n');
  f.git(['add', '.'], other);
  f.git(['commit', '-m', 'Remote change'], other);
  f.git(['push', 'origin', 'main'], other);
  const before = f.git(['--git-dir', f.remote, 'rev-parse', 'main']);
  assert.throws(() => f.publisher.publish(), /Git push failed/);
  assert.equal(f.git(['--git-dir', f.remote, 'rev-parse', 'main']), before);
  assert.equal(f.git(['--git-dir', f.remote, 'tag']), '');
  assert.deepEqual(f.state.releases, []);
});

test('CLI rejects duplicate destinations and unknown stages', () => {
  assert.deepEqual(parseArguments(['publish', '--owner', 'resrge', '--repo', 'Uninstallr']),
    { stage: 'publish', options: { owner: 'resrge', repo: 'Uninstallr' } });
  assert.throws(() => parseArguments(['publish', '--owner', 'one', '--owner', 'two']), /once each/);
  assert.throws(() => parseArguments(['delete']), /Usage:/);
});
