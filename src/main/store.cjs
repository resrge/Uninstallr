'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

class StateStore {
  constructor(directory) {
    this.directory = directory;
    this.history = [];
    this.settings = { includeWinget: false, updateAutoCheck: true, keepAppIds: [] };
    this.warning = null;
    this.historyWritable = true;
  }

  async init() {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const kind of ['history', 'settings']) {
      try {
        const filename = path.join(this.directory, `${kind}.json`);
        const stat = await fs.stat(filename);
        if (stat.size > 16 * 1024 * 1024) throw new Error('Stored file exceeds the size limit.');
        const value = JSON.parse(await fs.readFile(filename, 'utf8'));
        if (kind === 'history') {
          if (!Array.isArray(value) || value.some(item => !item || typeof item !== 'object' || typeof item.appId !== 'string')) {
            throw new Error('Invalid activity history.');
          }
          this.history = value.slice(-500);
        } else {
          if (!value || typeof value.includeWinget !== 'boolean') throw new Error('Invalid settings file.');
          if (value.keepAppIds !== undefined && (!Array.isArray(value.keepAppIds) || value.keepAppIds.length > 5000 || value.keepAppIds.some(id => typeof id !== 'string' || id.length > 300 || !id.length))) throw new Error('Invalid kept application list.');
          if (value.updateAutoCheck !== undefined && typeof value.updateAutoCheck !== 'boolean') throw new Error('Invalid automatic update preference.');
          this.settings = { includeWinget: value.includeWinget, updateAutoCheck: value.updateAutoCheck !== false, keepAppIds: value.keepAppIds || [] };
        }
      } catch (error) {
        if (error.code !== 'ENOENT') {
          this.warning = `Could not read ${kind}.json. The existing file has been preserved. ${error.message}`;
          if (kind === 'history') this.historyWritable = false;
        }
      }
    }
  }

  async atomicWrite(kind, value) {
    const target = path.join(this.directory, `${kind}.json`);
    const temporary = path.join(this.directory, `.${kind}-${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, target);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
  }

  async assertHistoryWritable() {
    if (!this.historyWritable) throw new Error(this.warning || 'Activity history is unavailable.');
    // Also verifies the destination before any irreversible operation begins.
    await this.atomicWrite('history', this.history);
  }

  async append(result) {
    if (!this.historyWritable) throw new Error(this.warning || 'Activity history is unavailable.');
    const row = { ...result, id: randomUUID() };
    const next = [...this.history, row].slice(-500);
    await this.atomicWrite('history', next);
    this.history = next;
    return row;
  }

  async saveSettings(value) {
    const next = {
      includeWinget: value.includeWinget === undefined ? this.settings.includeWinget : value.includeWinget === true,
      updateAutoCheck: value.updateAutoCheck === undefined ? this.settings.updateAutoCheck : value.updateAutoCheck === true,
      keepAppIds: value.keepAppIds === undefined ? this.settings.keepAppIds : value.keepAppIds
    };
    await this.atomicWrite('settings', next);
    this.settings = next;
  }
}

module.exports = { StateStore };
