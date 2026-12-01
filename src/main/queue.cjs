'use strict';

const { EventEmitter } = require('node:events');

class UninstallQueue extends EventEmitter {
  constructor({ execute, record, demo = false }) {
    super();
    this.execute = execute;
    this.record = record;
    this.demo = demo;
    this.running = false;
    this.stopping = false;
    this.completion = Promise.resolve([]);
  }

  start(plan) {
    if (this.running) throw new Error('An uninstall batch is already running.');
    if (!plan || !Array.isArray(plan.items) || !plan.items.length) throw new Error('The uninstall plan is empty.');
    this.running = true;
    this.stopping = false;
    this.completion = this.run(plan);
    return { started: true };
  }

  stop() {
    if (this.running) this.stopping = true;
    return { stopping: this.running && this.stopping };
  }

  async run(plan) {
    const results = [];
    const total = plan.items.length;
    this.emit('event', { type: 'started', total });
    try {
      for (let index = 0; index < total; index++) {
        if (this.stopping) break;
        const item = plan.items[index];
        this.emit('event', { type: 'item-started', appId: item.appId, index, total });
        const startedAt = new Date().toISOString();
        let result;
        try {
          result = await this.execute({ planId: plan.planId, appId: item.appId });
          if (!result || result.appId !== item.appId || !['removed', 'completed', 'failed', 'cancelled', 'demo', 'skipped'].includes(result.status)) {
            throw new Error('The helper returned an invalid uninstall result. Check Windows before trying again.');
          }
        } catch (error) {
          result = {
            appId: item.appId, name: item.name, status: 'failed', exitCode: null,
            message: error.message || 'The helper stopped unexpectedly. The application state is unknown.',
            rebootRequired: false, startedAt, finishedAt: new Date().toISOString()
          };
        }
        result = { ...result, demo: this.demo };
        try {
          await this.record(result);
        } catch (error) {
          result = { ...result, logError: `History could not be saved: ${error.message}` };
          this.stopping = true;
        }
        results.push(result);
        this.emit('event', { type: 'item-finished', result, index, total });
        // A process exit alone does not establish that an uninstall finished.
        if (!['removed', 'demo'].includes(result.status) || result.rebootRequired) this.stopping = true;
      }
    } finally {
      const stopped = this.stopping;
      this.running = false;
      this.stopping = false;
      this.emit('event', { type: 'finished', stopped, results });
    }
    return results;
  }
}

module.exports = { UninstallQueue };
