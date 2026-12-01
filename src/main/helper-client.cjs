'use strict';

const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_LINE = 16 * 1024 * 1024;

class HelperClient {
  constructor({ root, resourcesPath, packaged = false, demo = false, helperPath = process.env.UNINSTALLR_HELPER }) {
    this.root = root;
    this.resourcesPath = resourcesPath;
    this.packaged = packaged;
    this.demo = demo;
    // A developer may select a compiled helper; installed applications always
    // use the executable delivered alongside their own application resources.
    this.helperPath = packaged ? undefined : helperPath;
    this.child = null;
    this.pending = new Map();
    this.buffer = '';
    this.diagnostics = '';
    this.ready = false;
    this.fatal = null;
    this.startPromise = null;
  }

  candidates() {
    const extra = this.demo ? ['--demo'] : [];
    if (this.packaged) {
      const executable = path.join(this.resourcesPath, 'helper', 'uninstallr-helper.exe');
      if (!fs.existsSync(executable)) throw new Error('The packaged Windows helper is missing. Rebuild the complete app folder.');
      return [{ executable, args: extra }];
    }
    if (this.helperPath) {
      if (!path.isAbsolute(this.helperPath) || !fs.existsSync(this.helperPath) || !fs.statSync(this.helperPath).isFile()) {
        throw new Error('UNINSTALLR_HELPER must be an absolute path to a compiled Rust helper executable.');
      }
      return [{ executable: this.helperPath, args: extra }];
    }
    const executable = process.platform === 'win32'
      ? path.join(this.root, 'helper', 'target', 'x86_64-pc-windows-msvc', 'debug', 'uninstallr-helper.exe')
      : path.join(this.root, 'helper', 'target', 'debug', 'uninstallr-helper');
    if (!fs.existsSync(executable)) {
      throw new Error('The development Rust helper is missing. Run npm run build:helper:dev, or use npm start / npm run demo to build it automatically.');
    }
    return [{ executable, args: extra }];
  }

  start() {
    if (!this.startPromise) this.startPromise = this.open();
    return this.startPromise;
  }

  async open() {
    const candidates = this.candidates();
    let lastError;
    for (const candidate of candidates) {
      try {
        await this.launch(candidate);
        const info = await this.request('hello', {}, 15000);
        if (!info || info.demo !== this.demo || typeof info.version !== 'string') {
          throw new Error('The helper returned an incompatible handshake.');
        }
        const expectedVersion = JSON.parse(fs.readFileSync(path.join(this.root, 'package.json'), 'utf8')).version;
        if (info.version !== expectedVersion) {
          throw new Error(`The Rust helper version (${info.version}) does not match Uninstallr (${expectedVersion}). ${this.packaged ? 'Reinstall the complete matching application build.' : 'Run npm run build:helper:dev to rebuild it.'}`);
        }
        this.ready = true;
        return info;
      } catch (error) {
        lastError = error;
        this.close();
        if (error.code !== 'ENOENT') break;
        this.fatal = null;
      }
    }
    const message = lastError?.code === 'ENOENT'
      ? 'The Rust helper executable could not be started. Rebuild the helper for this operating system and architecture.'
      : (lastError?.message || 'The Windows helper could not start.');
    this.fatal = new Error(message);
    throw this.fatal;
  }

  launch({ executable, args }) {
    this.buffer = '';
    this.diagnostics = '';
    this.fatal = null;
    return new Promise((resolve, reject) => {
      const child = spawn(executable, args, {
        cwd: this.packaged ? path.dirname(executable) : this.root, shell: false, windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: process.env
      });
      this.child = child;
      child.once('spawn', resolve);
      child.once('error', error => {
        reject(error);
        if (this.child === child) this.fail(error);
      });
      child.stdin.on('error', error => { if (this.child === child) this.fail(error); });
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => { if (this.child === child) this.read(chunk); });
      child.stderr.on('data', chunk => {
        if (this.child === child) this.diagnostics = (this.diagnostics + chunk).slice(-32000);
      });
      child.once('close', (code, signal) => {
        if (this.child === child) this.fail(new Error(`The Windows helper closed (${signal || (code ?? 'unknown')}). Any running vendor uninstaller may still be open; check Windows before retrying.${this.diagnostics ? '\n' + this.diagnostics.slice(-1800) : ''}`));
      });
    });
  }

  read(chunk) {
    this.buffer += chunk;
    if (this.buffer.length > MAX_LINE) return this.fail(new Error('The helper response exceeded its size limit.'));
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '');
      this.buffer = this.buffer.slice(newline + 1);
      if (!line) continue;
      let message;
      try { message = JSON.parse(line); }
      catch { return this.fail(new Error('The helper sent an invalid JSON response.')); }
      if (!message || typeof message.id !== 'string' || typeof message.ok !== 'boolean') {
        return this.fail(new Error('The helper sent an invalid protocol response.'));
      }
      const pending = this.pending.get(message.id);
      if (!pending) return this.fail(new Error('The helper sent an unrecognized response identity.'));
      this.pending.delete(message.id);
      clearTimeout(pending.timer);
      if (message.ok) pending.resolve(message.result);
      else {
        const error = new Error(message.error?.message || 'The requested operation failed.');
        error.code = message.error?.code || 'HELPER_ERROR';
        pending.reject(error);
      }
    }
  }

  request(method, params = {}, timeout = 180000) {
    if (!this.child || this.fatal) return Promise.reject(this.fatal || new Error('The helper is not running.'));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const timer = timeout > 0 ? setTimeout(() => {
        this.fail(new Error(`The ${method} operation did not respond. Restart Uninstallr to reconnect the helper.`));
      }, timeout) : null;
      this.pending.set(id, { resolve, reject, timer, method });
      this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n', error => {
        if (error) this.fail(error);
      });
    });
  }

  fail(error) {
    this.fatal = error;
    this.ready = false;
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    // Do not kill the helper here: it may be supervising a live uninstaller.
  }

  close() {
    const child = this.child;
    this.child = null;
    this.ready = false;
    this.fail(new Error('The helper was closed.'));
    if (child && child.exitCode === null) {
      child.stdin.end();
      child.kill();
    }
  }
}

module.exports = { HelperClient };
