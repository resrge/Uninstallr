'use strict';

// The PowerShell wrapper owns the build. This module owns its GitHub preflight,
// successful-build receipt, and publication. Every child receives argument arrays.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { parseRepository, parseVersion, validateUpdateConfig } = require('../src/main/update-core.cjs');

const PROJECT_ROOT = path.resolve(__dirname, '..');
const STATE_DIRECTORY = 'build/github-publish';
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;
const GIT_AUTH = ['-c', 'credential.helper=', '-c', 'credential.https://github.com.helper=',
  '-c', 'credential.https://github.com.helper=!gh auth git-credential'];

function nativeRunner(command, args, options) {
  const env = { ...process.env, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1',
    GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
  // A caller's alternate index/worktree must not redirect a project publication.
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR',
    'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];
  return spawnSync(command, args, { cwd: options.cwd, encoding: 'utf8', shell: false,
    windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 30 * 60 * 1000, env });
}

function hashFile(filename) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.allocUnsafe(1024 * 1024);
  const fd = fs.openSync(filename, 'r');
  try {
    let bytes;
    while ((bytes = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, bytes));
  } finally { fs.closeSync(fd); }
  return hash.digest('hex');
}

function readJson(filename, maximum = 1024 * 1024) {
  const stat = fs.lstatSync(filename);
  if (!stat.isFile() || stat.size > maximum) throw new Error(`Invalid or oversized metadata file: ${path.basename(filename)}`);
  return JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
}

function writeJson(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    fs.renameSync(temporary, filename);
  } finally { fs.rmSync(temporary, { force: true }); }
}

function sameRepository(value, target) {
  try {
    const parsed = parseRepository(value);
    return parsed && parsed.owner.toLowerCase() === target.owner.toLowerCase() &&
      parsed.repo.toLowerCase() === target.repo.toLowerCase();
  } catch { return false; }
}

function sameRemote(value, target) {
  return typeof value === 'string' && /^(?:https:\/\/github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)/i.test(value) &&
    sameRepository(value, target);
}

function inspectArtifacts(root, version) {
  const directory = path.join(root, 'dist', 'installer');
  const name = `Uninstallr-${version}-Setup-x64.exe`;
  const names = [name, `${name}.sha256`, 'latest.json'];
  const files = names.map(name => {
    const filename = path.join(directory, name);
    const stat = fs.lstatSync(filename);
    if (!stat.isFile() || stat.size <= 0 || stat.size > MAX_INSTALLER_BYTES) {
      throw new Error(`The release asset is missing, empty, or invalid: ${name}`);
    }
    return { name, filename, size: stat.size, sha256: hashFile(filename) };
  });
  const header = Buffer.alloc(2);
  const fd = fs.openSync(files[0].filename, 'r');
  try { fs.readSync(fd, header, 0, 2, 0); } finally { fs.closeSync(fd); }
  if (header.toString('ascii') !== 'MZ') throw new Error('The installer does not have a Windows executable header. Rebuild it.');
  if (files[1].size > 1024 || files[2].size > 16384) throw new Error('Release checksum or manifest is oversized. Rebuild it.');
  const checksum = fs.readFileSync(files[1].filename, 'utf8').trim();
  if (checksum !== `${files[0].sha256}  ${name}`) throw new Error('The installer checksum does not match the EXE. Rebuild all release assets together.');
  const manifest = readJson(files[2].filename, 16384);
  if (manifest.schemaVersion !== 1 || manifest.version !== version || manifest.platform !== 'win32' ||
      manifest.arch !== 'x64' || manifest.file !== name || manifest.size !== files[0].size ||
      manifest.sha256 !== files[0].sha256) {
    throw new Error('latest.json does not match this version and installer. Rebuild all release assets together.');
  }
  return files;
}

class Publisher {
  constructor({ root = PROJECT_ROOT, owner = 'resrge', repo = 'Uninstallr', run = nativeRunner, log = console.log } = {}) {
    this.root = fs.realpathSync(root);
    this.target = parseRepository(`${owner}/${repo}`);
    this.slug = `${this.target.owner}/${this.target.repo}`;
    this.url = `https://github.com/${this.slug}.git`;
    this.apiBase = `repos/${this.slug}`;
    this.run = run;
    this.log = log;
    this.gitCommand = process.platform === 'win32' ? 'git.exe' : 'git';
    this.ghCommand = process.platform === 'win32' ? 'gh.exe' : 'gh';
    this.planPath = path.join(this.root, STATE_DIRECTORY, 'plan.json');
    this.receiptPath = path.join(this.root, STATE_DIRECTORY, 'successful-build.json');
  }

  execute(command, args, label, accepted = [0]) {
    const result = this.run(command, args, { cwd: this.root });
    if (result.error) {
      if (result.error.code === 'ENOENT') throw new Error(`${command} was not found. Install Git for Windows and GitHub CLI, then open a new terminal.`);
      throw new Error(`${label} could not finish: ${result.error.message}`);
    }
    if (!accepted.includes(result.status)) {
      const detail = String(result.stderr || '').trim().slice(0, 3000);
      throw new Error(`${label} failed (exit ${result.status}).${detail ? `\n${detail}` : ''}`);
    }
    return { ...result, stdout: String(result.stdout || ''), stderr: String(result.stderr || '') };
  }

  git(args, accepted = [0], network = false) {
    return this.execute(this.gitCommand, network ? [...GIT_AUTH, ...args] : args, 'Git ' + args[0], accepted);
  }

  gh(args, accepted = [0]) { return this.execute(this.ghCommand, args, 'GitHub ' + args.slice(0, 2).join(' '), accepted); }

  api(endpoint, { absent = false, pages = false } = {}) {
    const args = ['api', '--hostname', 'github.com', endpoint];
    if (pages) args.push('--paginate', '--slurp');
    const result = this.gh(args, absent ? [0, 1] : [0]);
    if (result.status !== 0) {
      let error;
      try { error = JSON.parse(result.stdout); } catch { /* gh also reports the HTTP status on stderr. */ }
      if (absent && (String(error?.status) === '404' || /\(HTTP 404\)/.test(result.stderr))) return null;
      throw new Error(`GitHub could not read ${endpoint}: ${result.stderr.trim() || 'request failed'}`);
    }
    try { return JSON.parse(result.stdout); } catch { throw new Error(`GitHub returned invalid JSON for ${endpoint}.`); }
  }

  packageInfo() {
    const pkg = readJson(path.join(this.root, 'package.json'));
    const parsed = parseVersion(pkg.version);
    if (pkg.version !== parsed.version) throw new Error('package.json must use a version without a v prefix.');
    const updates = validateUpdateConfig(pkg.updates, pkg.version);
    if (!updates || !sameRepository(`${updates.owner}/${updates.repo}`, this.target)) {
      throw new Error(`Configure updates for ${this.slug} before building: npm.cmd run configure:updates -- ${this.target.owner} ${this.target.repo}`);
    }
    return { pkg, version: parsed.version, tag: `v${parsed.version}`, prerelease: parsed.prerelease.length > 0 };
  }

  localRepository({ initialize = false } = {}) {
    this.git(['--version']);
    const result = this.git(['rev-parse', '--show-toplevel'], [0, 128]);
    if (result.status === 0) {
      if (fs.realpathSync(result.stdout.trim()) !== this.root) {
        throw new Error('This project is inside another Git repository. Move it to its own folder or clone the intended Uninstallr repository.');
      }
    } else {
      if (fs.existsSync(path.join(this.root, '.git')) || !/not a git repository/i.test(result.stderr)) {
        throw new Error('The local Git repository cannot be read. Repair it before publishing.');
      }
      if (!initialize) return { exists: false, branch: 'main', head: null };
      this.git(['init', '--initial-branch=main']);
    }
    const branchResult = this.git(['symbolic-ref', '--quiet', '--short', 'HEAD'], [0, 1]);
    if (branchResult.status !== 0) throw new Error('Publishing requires a local branch. Check out the intended branch first.');
    const branch = branchResult.stdout.trim();
    this.git(['check-ref-format', '--branch', branch]);
    if (this.git(['diff', '--name-only', '--diff-filter=U', '-z']).stdout) throw new Error('Resolve Git merge conflicts before publishing.');
    for (const marker of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-merge', 'rebase-apply']) {
      const markerPath = this.git(['rev-parse', '--git-path', marker]).stdout.trim();
      if (fs.existsSync(path.resolve(this.root, markerPath))) throw new Error('Finish the in-progress Git merge, rebase, or cherry-pick before publishing.');
    }
    const remotes = this.git(['remote']).stdout.trim().split(/\r?\n/).filter(Boolean);
    if (remotes.includes('origin')) {
      for (const args of [['remote', 'get-url', '--all', 'origin'], ['remote', 'get-url', '--push', '--all', 'origin']]) {
        const urls = this.git(args).stdout.trim().split(/\r?\n/).filter(Boolean);
        if (urls.length !== 1 || !sameRemote(urls[0], this.target)) {
          throw new Error(`The origin fetch/push destination must be exactly ${this.slug}, with one URL. Existing remotes were not changed.`);
        }
      }
    }
    // Check URL rewrites even when origin does not exist yet. All network writes
    // below use this explicit URL instead of configurable default push refspecs.
    const rewritten = this.git(['ls-remote', '--get-url', this.url]).stdout.trim();
    if (!sameRemote(rewritten, this.target)) throw new Error('A Git URL rewrite redirects this repository elsewhere. Correct it before publishing.');
    const pushRules = this.git(['config', '--null', '--get-regexp', '^url\\..*\\.pushinsteadof$'], [0, 1]).stdout;
    for (const entry of pushRules.split('\0').filter(Boolean)) {
      const separator = entry.indexOf('\n');
      const key = entry.slice(0, separator);
      const prefix = entry.slice(separator + 1);
      if (separator < 0 || !prefix || !this.url.startsWith(prefix)) continue;
      const replacement = key.slice(4, -'.pushinsteadof'.length) + this.url.slice(prefix.length);
      if (!sameRemote(replacement, this.target)) throw new Error('A Git push URL rewrite redirects this repository elsewhere. Correct it before publishing.');
    }
    const headResult = this.git(['rev-parse', '--verify', 'HEAD'], [0, 128]);
    return { exists: true, branch, head: headResult.status === 0 ? headResult.stdout.trim() : null, hasOrigin: remotes.includes('origin') };
  }

  sourceFingerprint() {
    const names = new Set(this.git(['ls-files', '--cached', '--others', '--exclude-standard', '-z']).stdout.split('\0').filter(Boolean));
    const hash = crypto.createHash('sha256');
    let count = 0;
    for (const name of [...names].sort()) {
      if (/^(?:build|dist|node_modules|\.venv|\.secrets|signing)(?:\/|$)/i.test(name) ||
          /(?:^|\/)\.env(?:\.|$)/i.test(name) && !/(?:^|\/)\.env\.example$/i.test(name) ||
          /\.(?:pfx|p12|pem|key)$/i.test(name)) {
        throw new Error('Generated output or a credential/signing file is tracked by Git. Remove it from the Git index before publishing.');
      }
      const filename = path.resolve(this.root, name);
      if (!filename.startsWith(this.root + path.sep)) throw new Error('A source path escapes this project.');
      let stat;
      try { stat = fs.lstatSync(filename); }
      catch (error) {
        // A tracked deletion is reflected in the resulting source snapshot.
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      if (!stat.isFile()) throw new Error(`Source publication does not follow symlinks or nested repositories: ${name}`);
      hash.update(name).update('\0').update(hashFile(filename)).update('\0');
      count++;
    }
    if (!count) throw new Error('No project source files were found.');
    return { sha256: hash.digest('hex'), fileCount: count };
  }

  repositoryInfo() {
    const repository = this.api(this.apiBase, { absent: true });
    if (!repository) return null;
    if (!sameRepository(repository.full_name, this.target)) throw new Error('GitHub returned a different repository identity.');
    if (repository.private !== false) throw new Error('This automated workflow requires a public repository for tokenless app updates. Existing repository visibility was not changed.');
    if (repository.archived || repository.disabled || repository.permissions?.push !== true) throw new Error('The selected GitHub repository is archived, disabled, or not writable by this login.');
    return repository;
  }

  releaseInfo(tag) {
    const pages = this.api(`${this.apiBase}/releases?per_page=100`, { pages: true });
    if (!Array.isArray(pages) || pages.some(page => !Array.isArray(page))) throw new Error('GitHub returned an invalid release list.');
    const matches = pages.flat().filter(release => release.tag_name === tag);
    if (matches.length > 1) throw new Error('More than one release uses this version. Resolve the GitHub release conflict first.');
    return matches[0] || null;
  }

  remoteRefs(info) {
    const output = this.git(['ls-remote', '--heads', '--tags', this.url], [0], true).stdout;
    // Several refs can point at the same SHA; only the ref name is a unique key.
    const byName = new Map(output.trim().split(/\r?\n/).filter(Boolean).map(line => {
      const [sha, ref] = line.split(/\s+/, 2);
      return [ref, sha];
    }));
    const tag = byName.get(`refs/tags/${info.tag}^{}`) || byName.get(`refs/tags/${info.tag}`) || null;
    return { tag, branch: byName.get(`refs/heads/${info.branch}`) || null,
      hasHeads: [...byName.keys()].some(ref => ref.startsWith('refs/heads/')) };
  }

  preflight({ initialize = false, allowPublished = false } = {}) {
    const info = this.packageInfo();
    const user = this.api('user');
    if (typeof user.login !== 'string' || user.login.toLowerCase() !== this.target.owner.toLowerCase() ||
        !Number.isSafeInteger(user.id) || user.id <= 0) {
      throw new Error(`GitHub CLI must be signed in as ${this.target.owner}. Select that existing account with gh auth switch --hostname github.com --user ${this.target.owner}.`);
    }
    const local = this.localRepository({ initialize });
    const repository = this.repositoryInfo();
    const release = repository ? this.releaseInfo(info.tag) : null;
    if (release && release.draft !== true && !allowPublished) throw new Error(`${info.tag} is already published. Increase package.json's version and rebuild; published assets are never replaced.`);
    let remote = { tag: null, branch: null, hasHeads: false };
    if (repository) {
      remote = this.remoteRefs({ ...info, ...local });
      if (!local.head && remote.hasHeads) throw new Error('The GitHub repository already has commits. Clone it and copy the source into that checkout; a new ZIP history will not be pushed over it.');
    }
    return { ...info, ...local, user, repository, release, remote };
  }

  prepare() {
    const info = this.preflight({ initialize: true });
    const source = this.sourceFingerprint();
    writeJson(this.planPath, { schemaVersion: 1, repository: this.slug, version: info.version, branch: info.branch, source });
    fs.rmSync(this.receiptPath, { force: true });
    this.log(`GitHub ready: ${this.slug} (public), account ${info.user.login}, branch ${info.branch}.`);
    this.log('Source fingerprint recorded. Repository creation and publication wait for a successful installer build.');
    return info;
  }

  matchingPlan() {
    const info = this.packageInfo();
    this.localRepository();
    let plan;
    try { plan = readJson(this.planPath); } catch { throw new Error('No matching build preparation was found. Run build-installer.cmd to build and publish.'); }
    if (plan.schemaVersion !== 1 || plan.repository !== this.slug || plan.version !== info.version ||
        plan.source?.sha256 !== this.sourceFingerprint().sha256) {
      throw new Error('The source or update configuration changed after build preparation. Rebuild before publishing.');
    }
    return { info, plan };
  }

  recordBuild() {
    const { info, plan } = this.matchingPlan();
    const files = inspectArtifacts(this.root, info.version);
    const assets = files.map(({ name, size, sha256 }) => ({ name, size, sha256 }));
    const receipt = { ...plan, completedAt: new Date().toISOString(), assets };
    writeJson(this.receiptPath, receipt);
    this.log('Successful build recorded: source, installer, checksum, and manifest all match.');
    return receipt;
  }

  matchingBuild() {
    const { info, plan } = this.matchingPlan();
    let receipt;
    try { receipt = readJson(this.receiptPath); } catch { throw new Error('No successful build receipt was found. Run build-installer.cmd first; --publish-only only retries a completed build.'); }
    const files = inspectArtifacts(this.root, info.version);
    const assets = files.map(({ name, size, sha256 }) => ({ name, size, sha256 }));
    if (receipt.schemaVersion !== 1 || receipt.repository !== this.slug || receipt.version !== info.version ||
        receipt.source?.sha256 !== plan.source.sha256 || JSON.stringify(receipt.assets) !== JSON.stringify(assets)) {
      throw new Error('The release assets changed after the successful build. Rebuild before publishing.');
    }
    return { info, plan, receipt, files };
  }

  verifyDraft(release, info, marker, files, { complete = false, published = false } = {}) {
    if (!release || release.tag_name !== info.tag || release.draft !== !published ||
        release.target_commitish !== info.commit || release.prerelease !== info.prerelease ||
        typeof release.body !== 'string' || !release.body.includes(marker) || !Array.isArray(release.assets)) {
      throw new Error('An existing release does not match this exact source commit and build. Inspect the draft or use a new version; it was not overwritten.');
    }
    const expected = new Map(files.map(file => [file.name, file]));
    const seen = new Set();
    for (const asset of release.assets) {
      const file = expected.get(asset.name);
      if (!file || seen.has(asset.name) || asset.state !== 'uploaded' || asset.size !== file.size ||
          asset.digest !== `sha256:${file.sha256}`) {
        throw new Error('A draft release asset is incomplete or differs from this build. Inspect/remove that unpublished draft asset manually, or use a new version. No asset was overwritten.');
      }
      seen.add(asset.name);
    }
    if (complete && seen.size !== files.length) throw new Error('The release does not contain all three verified assets. It remains a draft.');
    return seen;
  }

  publish() {
    const build = this.matchingBuild(); // No GitHub request or write precedes artifact/source verification.
    const info = this.preflight({ allowPublished: true });
    if (!info.exists) throw new Error('The prepared local Git repository is missing. Rebuild before publishing.');
    if (info.branch !== build.plan.branch) throw new Error('The local Git branch changed after build preparation. Rebuild before publishing.');
    const buildId = crypto.createHash('sha256').update(JSON.stringify({ source: build.plan.source.sha256, assets: build.receipt.assets })).digest('hex');
    const markerFor = commit => `<!-- uninstallr-build:${buildId};commit:${commit} -->`;
    const releaseUrl = `https://github.com/${this.slug}/releases/tag/${encodeURIComponent(info.tag)}`;
    // Publication can succeed even if the final confirmation request loses its
    // connection. A retry may recognize that exact result, but never edit it.
    if (info.release && info.release.draft === false) {
      if (!info.head || info.remote.tag !== info.head || this.git(['status', '--porcelain', '--untracked-files=all']).stdout.trim()) {
        throw new Error(`${info.tag} is already published from different source. Increase the version and rebuild; published assets are never replaced.`);
      }
      this.verifyDraft(info.release, { ...info, commit: info.head }, markerFor(info.head), build.files,
        { complete: true, published: true });
      this.log(`This exact build is already published and has been verified: ${releaseUrl}`);
      return { commit: info.head, tag: info.tag, url: releaseUrl, alreadyPublished: true };
    }
    this.log(`Publishing verified Uninstallr ${info.version} to ${this.slug}.`);
    for (const [key, fallback] of [['user.name', info.user.login], ['user.email', `${info.user.id}+${info.user.login}@users.noreply.github.com`]]) {
      const configured = this.git(['config', '--get', key], [0, 1]);
      if (!configured.stdout.trim()) this.git(['config', '--local', key, fallback]);
    }
    this.git(['add', '--all', '--', '.']);
    const changes = this.git(['diff', '--cached', '--quiet'], [0, 1]).status === 1;
    const localTag = this.git(['rev-parse', '--verify', `${info.tag}^{commit}`], [0, 128]);
    if (changes && (localTag.status === 0 || info.remote.tag || info.release)) {
      throw new Error('This version already has a tag or draft, but the source needs a new commit. Increase the version and rebuild.');
    }
    if (changes) this.git(['commit', '-m', `build: prepare Uninstallr ${info.version}`]);
    const commit = this.git(['rev-parse', '--verify', 'HEAD']).stdout.trim();
    if (this.git(['status', '--porcelain', '--untracked-files=all']).stdout.trim() ||
        this.sourceFingerprint().sha256 !== build.plan.source.sha256) {
      throw new Error('Source changed while committing. Rebuild before publishing; nothing has been pushed.');
    }
    if ((localTag.status === 0 && localTag.stdout.trim() !== commit) || (info.remote.tag && info.remote.tag !== commit)) {
      throw new Error('The version tag points to another commit. Increase the version and rebuild; no tag was moved.');
    }
    const releaseInfo = { ...info, commit };
    const marker = markerFor(commit);
    if (info.release) this.verifyDraft(info.release, releaseInfo, marker, build.files);
    if (localTag.status !== 0) this.git(['tag', info.tag, commit]);
    if (!info.repository) {
      this.log(`Creating public repository ${this.slug}.`);
      this.gh(['repo', 'create', this.slug, '--public', '--description', 'Uninstallr Windows uninstall manager and installer releases']);
      if (!this.repositoryInfo()) throw new Error('The newly created repository could not be verified. Retry with --publish-only.');
    }
    if (!info.hasOrigin) this.git(['remote', 'add', 'origin', this.url]);
    this.localRepository();
    const tagObject = this.git(['rev-parse', '--verify', `refs/tags/${info.tag}`]).stdout.trim();
    if (this.git(['rev-parse', '--verify', `${tagObject}^{commit}`]).stdout.trim() !== commit) {
      throw new Error('The local version tag changed during publication. No source or tag was pushed.');
    }
    this.log('Pushing the source commit and matching version tag.');
    this.git(['push', '--atomic', '--porcelain', '--no-follow-tags', this.url,
      `${commit}:refs/heads/${info.branch}`, `${tagObject}:refs/tags/${info.tag}`], [0], true);
    this.git(['config', '--local', `branch.${info.branch}.remote`, 'origin']);
    this.git(['config', '--local', `branch.${info.branch}.merge`, `refs/heads/${info.branch}`]);
    const pushed = this.remoteRefs(releaseInfo);
    if (pushed.tag !== commit || pushed.branch !== commit) throw new Error('The pushed source branch and tag could not be verified. No release was published.');

    let release = this.releaseInfo(info.tag);
    if (!release) {
      const notesPath = path.join(this.root, STATE_DIRECTORY, 'release-notes.md');
      fs.writeFileSync(notesPath, `Uninstallr ${info.version} for Windows x64.\n\nIncludes the Inno Setup installer, SHA-256 checksum, and GitHub update manifest.\n\nSource commit: ${commit}\n\n${marker}\n`);
      const args = ['release', 'create', info.tag, '--repo', `github.com/${this.slug}`, '--draft', '--verify-tag',
        '--target', commit, '--title', `Uninstallr ${info.version}`, '--notes-file', notesPath];
      if (info.prerelease) args.push('--prerelease', '--latest=false');
      this.gh(args);
      release = this.releaseInfo(info.tag);
    }
    const present = this.verifyDraft(release, releaseInfo, marker, build.files);
    for (const file of build.files) {
      if (present.has(file.name)) continue;
      if (file.filename.includes('#')) throw new Error('GitHub CLI interprets # in asset paths as labels. Move the project to a path without #, rebuild, and retry.');
      this.log(`Uploading ${file.name}.`);
      this.gh(['release', 'upload', info.tag, file.filename, '--repo', `github.com/${this.slug}`]);
    }
    release = this.releaseInfo(info.tag);
    this.verifyDraft(release, releaseInfo, marker, build.files, { complete: true });
    // The draft is exposed to the updater only after GitHub confirms all digests.
    this.gh(['release', 'edit', info.tag, '--repo', `github.com/${this.slug}`, '--verify-tag',
      '--draft=false', `--prerelease=${info.prerelease}`, `--latest=${!info.prerelease}`]);
    release = this.releaseInfo(info.tag);
    this.verifyDraft(release, releaseInfo, marker, build.files, { complete: true, published: true });
    this.log(`Source pushed and release published: ${releaseUrl}`);
    return { commit, tag: info.tag, url: releaseUrl };
  }
}

function parseArguments(args) {
  const [stage, ...rest] = args;
  if (!['prepare', 'record-build', 'publish'].includes(stage)) throw new Error('Usage: node scripts/publish-github.cjs prepare|record-build|publish --owner OWNER --repo REPOSITORY');
  const options = {};
  for (let index = 0; index < rest.length; index += 2) {
    const key = rest[index];
    if (!['--owner', '--repo'].includes(key) || !rest[index + 1] || Object.hasOwn(options, key.slice(2))) throw new Error('Provide --owner and --repo once each, with their values.');
    options[key.slice(2)] = rest[index + 1];
  }
  return { stage, options };
}

if (require.main === module) {
  try {
    const { stage, options } = parseArguments(process.argv.slice(2));
    const publisher = new Publisher(options);
    if (stage === 'prepare') publisher.prepare();
    else if (stage === 'record-build') publisher.recordBuild();
    else publisher.publish();
  } catch (error) {
    console.error(`GITHUB WORKFLOW FAILED: ${error.message}`);
    console.error('A completed installer is kept in dist\\installer. After fixing a publication failure, retry with build-installer.cmd --publish-only.');
    process.exitCode = 1;
  }
}

module.exports = { Publisher, inspectArtifacts, hashFile, parseArguments, nativeRunner };
