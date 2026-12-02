'use strict';

const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');
const core = require('./update-core.cjs');

const MAX_JSON = 4 * 1024 * 1024;
const MAX_DOWNLOAD = 1024 * 1024 * 1024;
const REDIRECT_HOSTS = new Set(['github.com', 'api.github.com', 'release-assets.githubusercontent.com', 'objects.githubusercontent.com']);

class UpdateService extends EventEmitter {
  constructor({ currentVersion, config, cacheDirectory, enabled = false, autoCheck = true,
    fetcher = globalThis.fetch, clock = Date.now, launchInstaller = null }) {
    super();
    this.currentVersion = core.parseVersion(currentVersion).version;
    this.cacheDirectory = cacheDirectory;
    this.fetcher = fetcher;
    this.clock = clock;
    this.launchInstaller = launchInstaller;
    this.enabled = enabled;
    this.checkPromise = null;
    this.checkActive = false;
    this.abort = null;
    this.disposed = false;
    this.info = null;
    this.file = null;
    this.installPending = false;
    this.userCancelled = false;
    let configError = null;
    try { this.config = core.validateUpdateConfig(config || {}, currentVersion); }
    catch (error) { this.config = null; configError = error.message; }
    this.state = {
      status: !enabled ? 'disabled' : !this.config ? 'not-configured' : 'idle',
      currentVersion: this.currentVersion,
      repository: this.config ? `${this.config.owner}/${this.config.repo}` : null,
      channel: this.config?.channel || (core.parseVersion(currentVersion).prerelease.length ? 'preview' : 'stable'),
      autoCheck: autoCheck !== false, progress: null, downloadedBytes: 0, totalBytes: 0,
      version: null, releaseNotes: '', checkedAt: null, error: configError,
      message: !enabled ? 'Updates run in the packaged Windows app. Demo and source builds do not contact GitHub.'
        : !this.config ? (configError || 'Configure a GitHub release repository before building this app.')
          : 'Updates are downloaded in the background and installed when you choose Restart to update.'
    };
  }

  getState() { return { ...this.state }; }

  patch(value) {
    this.state = { ...this.state, ...value };
    this.emit('state', this.getState());
    return this.getState();
  }

  setAutoCheck(value) {
    if (typeof value !== 'boolean') throw new Error('Automatic update checks must be enabled or disabled.');
    if (!value && this.checkActive) {
      this.userCancelled = true;
      this.abort?.abort(new Error('Automatic checking was turned off.'));
    }
    return this.patch({ autoCheck: value });
  }

  throwIfCancelled() {
    if (this.disposed) throw new Error('Uninstallr is closing.');
    if (this.userCancelled) throw new Error('Automatic checking was turned off.');
  }

  async response(url, timeout, consume) {
    this.throwIfCancelled();
    const controller = new AbortController();
    this.abort = controller;
    const timer = setTimeout(() => controller.abort(new Error('The update request timed out.')), timeout);
    timer.unref?.();
    try {
      let target = new URL(url);
      for (let redirects = 0; redirects <= 5; redirects++) {
        this.throwIfCancelled();
        if (target.protocol !== 'https:' || target.username || target.password || target.port || !REDIRECT_HOSTS.has(target.hostname)) {
          throw new Error('The update server redirected outside the approved GitHub hosts.');
        }
        const result = await this.fetcher(target.href, {
          redirect: 'manual', signal: controller.signal,
          headers: { 'User-Agent': 'Uninstallr-Updater', Accept: 'application/vnd.github+json, application/octet-stream', 'Accept-Encoding': 'identity' }
        });
        this.throwIfCancelled();
        if ([301, 302, 303, 307, 308].includes(result.status)) {
          const location = result.headers.get('location');
          await result.body?.cancel().catch(() => {});
          if (!location || redirects === 5) throw new Error('GitHub returned too many redirects or an incomplete redirect.');
          target = new URL(location, target);
          continue;
        }
        if (!result.ok) {
          await result.body?.cancel().catch(() => {});
          if (result.status === 404) throw new Error('The GitHub release repository was not found. It must have public releases.');
          if ([401, 403, 429].includes(result.status)) throw new Error('GitHub denied the request or its API rate limit was reached. Try again later.');
          throw new Error(`GitHub returned HTTP ${result.status}.`);
        }
        return await consume(result);
      }
    } catch (error) {
      // Also releases a body rejected from headers, before an iterator can cancel it.
      controller.abort(error);
      throw error;
    } finally {
      clearTimeout(timer);
      if (this.abort === controller) this.abort = null;
    }
  }

  async json(url) {
    return this.response(url, 30000, async response => {
      const announced = Number(response.headers.get('content-length'));
      if (announced > MAX_JSON || !response.body) throw new Error('The update metadata is empty or exceeds its size limit.');
      const chunks = [];
      let length = 0;
      for await (const part of response.body) {
        this.throwIfCancelled();
        const chunk = Buffer.from(part);
        length += chunk.length;
        if (length > MAX_JSON) throw new Error('The update metadata exceeds its size limit.');
        chunks.push(chunk);
      }
      try { return JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '')); }
      catch { throw new Error('GitHub returned invalid update metadata.'); }
    });
  }

  check() {
    if (!this.enabled || !this.config || this.disposed) return Promise.resolve(this.getState());
    if (this.checkPromise) return this.checkPromise;
    if (['ready', 'installing'].includes(this.state.status)) return Promise.resolve(this.getState());
    this.checkActive = true;
    this.checkPromise = this.performCheck().finally(() => { this.checkPromise = null; this.checkActive = false; });
    return this.checkPromise;
  }

  async performCheck() {
    this.userCancelled = false;
    this.patch({ status: 'checking', error: null, message: 'Checking GitHub Releases…', progress: null });
    try {
      const { owner, repo, channel } = this.config;
      const releases = await this.json(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/releases?per_page=100`);
      this.throwIfCancelled();
      if (!Array.isArray(releases)) throw new Error('GitHub returned an invalid release list.');
      const chosen = core.selectRelease(releases, this.currentVersion, channel);
      const checkedAt = new Date(this.clock()).toISOString();
      if (!chosen) {
        this.info = null;
        return this.patch({ status: 'none', checkedAt, version: null, releaseNotes: '', error: null,
          message: releases.length ? 'No newer release is available for this update channel.' : 'No published releases are available yet.' });
      }
      const { release, version } = chosen;
      const asset = core.selectInstallerAsset(release, version);
      const url = core.validateReleaseAssetURL(asset.browser_download_url, this.config, release.tag_name, asset.name);
      let sha256 = core.normalizeSha256(asset.digest);
      const manifests = (release.assets || []).filter(item => item.name === 'latest.json' && item.state === 'uploaded');
      if (manifests.length > 1) throw new Error('The release contains multiple update manifests.');
      if (manifests.length === 1) {
        const manifestURL = core.validateReleaseAssetURL(manifests[0].browser_download_url, this.config, release.tag_name, 'latest.json');
        const manifest = await this.json(manifestURL);
        const manifestHash = core.validateManifest(manifest, { version, asset });
        if (sha256 && sha256 !== manifestHash) throw new Error('The GitHub asset digest and update manifest do not match.');
        sha256 = manifestHash;
      }
      if (!sha256) throw new Error('The release has no valid SHA-256 checksum. Publish its latest.json file with the installer.');
      this.throwIfCancelled();
      this.info = { version, asset, url, sha256, releaseTag: release.tag_name };
      this.patch({ status: 'available', version, checkedAt, releaseNotes: String(release.body || '').slice(0, 20000),
        totalBytes: asset.size, downloadedBytes: 0, message: `Version ${version} is available. Preparing its verified download…` });
      await this.download();
    } catch (error) {
      if (!this.disposed) {
        if (this.userCancelled) {
          this.info = null;
          this.file = null;
          this.patch({ status: 'idle', error: null, version: null, releaseNotes: '', progress: null, downloadedBytes: 0, totalBytes: 0,
            message: 'Automatic updates are off. Choose Check for updates when you want to check manually.' });
        }
        else this.patch({ status: 'error', error: error.message || 'The update check failed.',
          message: 'The update could not be prepared. Your current application remains available.', progress: null });
      }
    }
    return this.getState();
  }

  async hashFile(file) {
    const stat = await fsp.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_DOWNLOAD) throw new Error('The downloaded installer is not a valid regular file.');
    const hash = createHash('sha256');
    let size = 0;
    let prefix = Buffer.alloc(0);
    for await (const chunk of fs.createReadStream(file)) {
      size += chunk.length;
      if (size > MAX_DOWNLOAD) throw new Error('The downloaded installer exceeds its size limit.');
      if (prefix.length < 2) prefix = Buffer.concat([prefix, chunk]).subarray(0, 2);
      hash.update(chunk);
    }
    return { sha256: hash.digest('hex'), size, executable: prefix.equals(Buffer.from('MZ')) };
  }

  async download() {
    this.throwIfCancelled();
    const info = this.info;
    const folder = path.join(this.cacheDirectory, info.sha256);
    const destination = path.join(folder, info.asset.name);
    const partial = path.join(folder, `.download-${randomUUID()}.part`);
    await fsp.mkdir(folder, { recursive: true, mode: 0o700 });
    this.throwIfCancelled();
    this.patch({ status: 'downloading', progress: 0, message: `Downloading Uninstallr ${info.version}…` });
    let existing = null;
    try {
      existing = await this.hashFile(destination);
    } catch (error) {
      if (error.code !== 'ENOENT') await fsp.rm(destination, { force: true }).catch(() => {});
    }
    this.throwIfCancelled();
    if (existing?.sha256 === info.sha256 && existing.size === info.asset.size && existing.executable) {
      this.file = destination;
      return this.patch({ status: 'ready', progress: 1, downloadedBytes: existing.size,
        message: `Version ${info.version} is downloaded and verified. Restart to update when you are ready.` });
    }
    let output;
    try {
      output = await fsp.open(partial, 'wx', 0o600);
      await this.response(info.url, 20 * 60 * 1000, async response => {
        const announced = Number(response.headers.get('content-length'));
        if (!response.body || (announced && announced !== info.asset.size)) throw new Error('The installer download size does not match the release metadata.');
        const hash = createHash('sha256');
        let received = 0;
        let prefix = Buffer.alloc(0);
        let lastEvent = 0;
        for await (const part of response.body) {
          this.throwIfCancelled();
          const chunk = Buffer.from(part);
          received += chunk.length;
          if (received > info.asset.size || received > MAX_DOWNLOAD) throw new Error('The installer download exceeded its declared size.');
          if (prefix.length < 2) prefix = Buffer.concat([prefix, chunk]).subarray(0, 2);
          hash.update(chunk);
          await output.writeFile(chunk);
          if (this.clock() - lastEvent >= 200 || received === info.asset.size) {
            this.patch({ downloadedBytes: received, progress: received / info.asset.size });
            lastEvent = this.clock();
          }
        }
        if (received !== info.asset.size) throw new Error('The installer download was incomplete.');
        if (hash.digest('hex') !== info.sha256) throw new Error('The installer checksum did not match. The download was rejected.');
        if (!prefix.equals(Buffer.from('MZ'))) throw new Error('The download is not a Windows executable.');
      });
      await output.sync();
      await output.close();
      output = null;
      this.throwIfCancelled();
      await fsp.rm(destination, { force: true });
      await fsp.rename(partial, destination);
      this.throwIfCancelled();
      this.file = destination;
      this.patch({ status: 'ready', progress: 1, downloadedBytes: info.asset.size, error: null,
        message: `Version ${info.version} is downloaded and verified. Restart to update when you are ready.` });
    } finally {
      await output?.close().catch(() => {});
      await fsp.rm(partial, { force: true }).catch(() => {});
    }
  }

  async install({ processId, installDirectory }) {
    if (this.installPending || this.state.status !== 'ready' || !this.file || !this.info) throw new Error('A verified update is not ready to install.');
    if (!Number.isInteger(processId) || processId <= 0 || !path.isAbsolute(installDirectory)) throw new Error('The update launch context is invalid.');
    if (!this.enabled || typeof this.launchInstaller !== 'function') throw new Error('Installer launching is unavailable in this environment.');
    this.installPending = true;
    try {
      // Verify again immediately before execution; a cached .exe is never trusted by name alone.
      const check = await this.hashFile(this.file);
      if (check.sha256 !== this.info.sha256 || check.size !== this.info.asset.size || !check.executable) {
        throw new Error('The downloaded installer changed after verification. Check for updates again.');
      }
      const log = path.join(this.cacheDirectory, 'install.log');
      const acknowledgement = path.join(this.cacheDirectory, `setup-ready-${randomUUID()}.txt`);
      await fsp.mkdir(this.cacheDirectory, { recursive: true });
      this.patch({ status: 'installing', error: null, message: 'Starting the installer. Uninstallr will close and reopen after the update.' });
      await this.launchInstaller(this.file, ['/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART',
        `/UPDATEPID=${processId}`, `/UPDATEACK=${acknowledgement}`, '/RELAUNCH', `/DIR=${installDirectory}`, `/LOG=${log}`], { acknowledgement, expected: `READY:${processId}`, log });
      return { started: true };
    } catch (error) {
      this.file = null;
      this.patch({ status: 'error', error: error.message, message: 'Setup did not confirm startup. Uninstallr remains open; check the update log and try again.' });
      throw error;
    } finally {
      this.installPending = false;
    }
  }

  dispose() {
    this.disposed = true;
    this.abort?.abort(new Error('Uninstallr is closing.'));
  }
}

module.exports = { UpdateService, MAX_DOWNLOAD };
