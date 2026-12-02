'use strict';

const { contextBridge, ipcRenderer } = require('electron');

// A method per capability: never expose ipcRenderer, shell, fs, or a run-command API.
contextBridge.exposeInMainWorld('uninstallr', Object.freeze({
  getInfo: () => ipcRenderer.invoke('uninstallr:info'),
  getInventory: options => ipcRenderer.invoke('uninstallr:inventory', options),
  createPlan: options => ipcRenderer.invoke('uninstallr:plan', options),
  runPlan: options => ipcRenderer.invoke('uninstallr:run', options),
  stopQueue: () => ipcRenderer.invoke('uninstallr:stop'),
  setKeepPreference: options => ipcRenderer.invoke('uninstallr:keep-preference', options),
  getHistory: () => ipcRenderer.invoke('uninstallr:history'),
  scanLeftovers: options => ipcRenderer.invoke('uninstallr:leftovers', options),
  exportReport: options => ipcRenderer.invoke('uninstallr:export', options),
  getUpdateState: () => ipcRenderer.invoke('uninstallr:update-state'),
  checkForUpdates: () => ipcRenderer.invoke('uninstallr:update-check'),
  installUpdate: () => ipcRenderer.invoke('uninstallr:update-install'),
  setUpdatePreferences: options => ipcRenderer.invoke('uninstallr:update-preferences', options),
  onUpdateEvent: callback => {
    if (typeof callback !== 'function') throw new TypeError('A callback is required.');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('uninstallr:update-event', listener);
    return () => ipcRenderer.removeListener('uninstallr:update-event', listener);
  },
  onQueueEvent: callback => {
    if (typeof callback !== 'function') throw new TypeError('A callback is required.');
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('uninstallr:queue-event', listener);
    return () => ipcRenderer.removeListener('uninstallr:queue-event', listener);
  }
}));
