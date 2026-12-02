'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu, session } = require('electron');
const path = require('node:path');
const fs = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { spawn } = require('node:child_process');
const { HelperClient } = require('./helper-client.cjs');
const { StateStore } = require('./store.cjs');
const { UninstallQueue } = require('./queue.cjs');
const { UpdateService } = require('./updater.cjs');
const validate = require('./validation.cjs');

const root = path.resolve(__dirname, '../..');
const rendererPath = path.join(root, 'src', 'renderer', 'index.html');
const rendererURL = pathToFileURL(rendererPath).href;
const demo = process.argv.includes('--demo') || process.platform !== 'win32';
let mainWindow = null;
let helper;
let helperStartup;
let startupError = null;
let state;
let queue;
let updater;
let updateStartupTimer;
let updateInterval;
let busy = false;
let confirmationOpen = false;
let closeMessageOpen = false;
let quitting = false;
let lastInventory = null;
let lastLeftovers = null;
const plans = new Map();

function assertIdle() {
  if (busy || confirmationOpen || queue.running) throw new Error('Wait for the current operation to finish.');
}

async function withHelper(operation) {
  assertIdle();
  busy = true;
  try {
    await helperStartup;
    if (!helper.ready) throw helper.fatal || new Error('The helper is not ready. Restart Uninstallr.');
    return await operation();
  } finally {
    busy = false;
  }
}

function bind(channel, handler) {
  ipcMain.handle(`uninstallr:${channel}`, async (event, payload) => {
    validate.assertTrustedSender(event, mainWindow?.webContents, rendererURL);
    return handler(payload);
  });
}

function registerHandlers() {
  bind('update-state', () => updater.getState());
  bind('update-check', () => {
    assertIdle();
    return updater.check();
  });
  bind('update-preferences', async params => {
    assertIdle();
    const { autoCheck } = validate.updateParams(params);
    busy = true;
    try {
      await state.saveSettings({ updateAutoCheck: autoCheck });
      return updater.setAutoCheck(autoCheck);
    } finally { busy = false; }
  });
  bind('update-install', async () => {
    assertIdle();
    if (quitting || !mainWindow || mainWindow.isDestroyed()) throw new Error('The application is closing.');
    confirmationOpen = true;
    try {
      const result = await updater.install({ processId: process.pid, installDirectory: path.dirname(process.execPath) });
      if (result.started) {
        // The installer holds/waits the original process handle. Never force-stop an uninstall.
        confirmationOpen = false;
        plans.clear();
        app.quit();
      }
      return result;
    } finally { confirmationOpen = false; }
  });
  bind('info', async () => {
    await helperStartup.catch(() => {});
    return {
      version: app.getVersion(), platform: process.platform, demo,
      helperReady: helper.ready, helperError: startupError || helper.fatal?.message || null,
      settings: { ...state.settings }, storageWarning: state.warning
    };
  });

  bind('inventory', params => withHelper(async () => {
    const options = validate.inventoryParams(params);
    const includeWinget = options.includeWinget ?? state.settings.includeWinget;
    const result = await helper.request('inventory', { includeWinget }, 180000);
    if (!result || !Array.isArray(result.apps) || !Array.isArray(result.sources) || result.demo !== demo) {
      throw new Error('The helper returned an incompatible inventory.');
    }
    lastInventory = result;
    plans.clear();
    if (includeWinget !== state.settings.includeWinget) await state.saveSettings({ includeWinget });
    return result;
  }));

  bind('keep-preference', async params => {
    assertIdle();
    if (!params || typeof params !== 'object' || Array.isArray(params) ||
        typeof params.appId !== 'string' || typeof params.keep !== 'boolean') throw new Error('Invalid keep preference.');
    const item = lastInventory?.apps?.find(app => app.id === params.appId);
    if (!item) throw new Error('Refresh the inventory before changing this preference.');
    const ids = new Set(state.settings.keepAppIds || []);
    if (params.keep) ids.add(item.id); else ids.delete(item.id);
    if (ids.size > 5000) throw new Error('The kept-app list is full.');
    await state.saveSettings({ keepAppIds: [...ids] });
    plans.clear();
    return { keepAppIds: [...ids] };
  });

  bind('plan', params => withHelper(async () => {
    const options = validate.planParams(params);
    if (options.appIds.some(id => (state.settings.keepAppIds || []).includes(id))) throw new Error('An application is marked Always keep. Remove that preference before planning its uninstall.');
    const result = await helper.request('plan', options, 60000);
    if (!result || typeof result.planId !== 'string' || !Array.isArray(result.items) || !result.items.length ||
        result.items.length > 50 || !Number.isFinite(Date.parse(result.expiresAt))) {
      throw new Error('The helper returned an invalid uninstall plan.');
    }
    const requestedIds = new Set(options.appIds);
    if (result.items.length !== requestedIds.size || result.items.some(item => !requestedIds.has(item.appId)) || new Set(result.items.map(item => item.appId)).size !== result.items.length) {
      throw new Error('The helper plan does not match the selected applications.');
    }
    // The renderer can only approve a plan that this process received from the helper.
    plans.clear();
    plans.set(result.planId, result);
    return result;
  }));

  bind('run', async params => {
    assertIdle();
    const { planId } = validate.planIdParams(params);
    const plan = plans.get(planId);
    if (plan?.items?.some(item => (state.settings.keepAppIds || []).includes(item.appId))) throw new Error('The selection now contains an Always keep application. Review the selection again.');
    if (!plan || Date.now() >= Date.parse(plan.expiresAt)) throw new Error('This plan has expired. Review the selection again.');
    if (!helper.ready) throw new Error('The helper disconnected. Restart the app and review a new plan.');
    confirmationOpen = true;
    try {
      await state.assertHistoryWritable();
      const names = plan.items.map(item => `• ${item.name} (${item.scope}; ${item.source})`).join('\n');
      const response = await dialog.showMessageBox(mainWindow, {
        type: demo ? 'info' : 'warning',
        title: demo ? 'Run a demo batch' : 'Confirm uninstall batch',
        message: demo ? `Simulate removing ${plan.items.length} application${plan.items.length === 1 ? '' : 's'}?` : `Uninstall ${plan.items.length} application${plan.items.length === 1 ? '' : 's'}?`,
        detail: `${names}\n\n${demo ? 'This is sample data. Nothing on this computer will be uninstalled.' : 'These applications will be removed using their registered uninstallers. Vendor prompts or Windows permission requests may appear. Save open work first. Leftover files will not be deleted.'}`,
        buttons: [demo ? 'Run demo' : 'Uninstall selected apps', 'Cancel'],
        defaultId: 1, cancelId: 1, noLink: true
      });
      if (response.response !== 0) return { started: false, cancelled: true };
      if (!mainWindow || mainWindow.isDestroyed() || quitting || !helper.ready) {
        throw new Error('The application closed or disconnected before confirmation completed. Nothing further was started.');
      }
      if (Date.now() >= Date.parse(plan.expiresAt)) throw new Error('This plan expired while awaiting confirmation. Review it again.');
      plans.delete(planId);
      return queue.start(plan);
    } finally {
      confirmationOpen = false;
    }
  });

  bind('stop', () => queue.stop());
  bind('history', () => [...state.history].reverse());
  bind('leftovers', params => withHelper(async () => {
    lastLeftovers = await helper.request('scanLeftovers', validate.scanParams(params), 60000);
    return lastLeftovers;
  }));

  bind('export', async params => {
    assertIdle();
    const { kind } = validate.reportParams(params);
    const data = kind === 'inventory' ? lastInventory : kind === 'leftovers' ? lastLeftovers : [...state.history].reverse();
    if (data === null) throw new Error(`Create a ${kind} report first.`);
    confirmationOpen = true;
    try {
      const response = await dialog.showSaveDialog(mainWindow, {
        title: 'Export Uninstallr report',
        defaultPath: path.join(app.getPath('documents'), `Uninstallr-${kind}${demo ? '-demo' : ''}-${new Date().toISOString().slice(0, 10)}.json`),
        filters: [{ name: 'JSON report', extensions: ['json'] }]
      });
      if (response.canceled || !response.filePath) return { saved: false, cancelled: true };
      const report = { application: 'Uninstallr', version: app.getVersion(), demo, kind, exportedAt: new Date().toISOString(), data };
      await fs.writeFile(response.filePath, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
      return { saved: true, fileName: path.basename(response.filePath) };
    } finally {
      confirmationOpen = false;
    }
  });
}

async function createWindow() {
  mainWindow = new BrowserWindow({
    title: 'Uninstallr', width: 1450, height: 930, minWidth: 1080, minHeight: 720,
    icon: path.join(root, 'assets', 'uninstallr.ico'),
    backgroundColor: '#f5f7fa', show: false, autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      webSecurity: true, allowRunningInsecureContent: false,
      webviewTag: false, spellcheck: false, devTools: !app.isPackaged
    }
  });
  Menu.setApplicationMenu(null);
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', event => event.preventDefault());
  mainWindow.webContents.on('will-attach-webview', event => event.preventDefault());
  mainWindow.webContents.on('will-prevent-unload', event => event.preventDefault());
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('close', event => {
    if (confirmationOpen && !quitting) { event.preventDefault(); return; }
    if (quitting || !queue.running) return;
    event.preventDefault();
    if (closeMessageOpen) return;
    closeMessageOpen = true;
    dialog.showMessageBox(mainWindow, {
      type: 'info', title: 'An uninstall is still running',
      message: 'Wait for the current uninstaller to finish.',
      detail: 'You can stop the remaining queue. The current vendor uninstaller stays open so it can finish or be cancelled normally.',
      buttons: ['Keep waiting', 'Stop after current app'], defaultId: 0, cancelId: 0, noLink: true
    }).then(response => { if (response.response === 1) queue.stop(); }).finally(() => { closeMessageOpen = false; });
  });
  mainWindow.on('closed', () => { mainWindow = null; });
  await mainWindow.loadFile(rendererPath);
}

if (!app.requestSingleInstanceLock({ demo })) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });
  app.whenReady().then(async () => {
    app.setAppUserModelId('com.uninstallr.desktop');
    session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false));
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      // The desktop UI is entirely local; it has no remote content or telemetry.
      callback({ cancel: !['file:', 'devtools:'].includes(new URL(details.url).protocol) });
    });
    state = new StateStore(path.join(app.getPath('userData'), demo ? 'demo' : 'live'));
    await state.init();
    let updateConfig = require(path.join(root, 'package.json')).updates || {};
    if (app.isPackaged) {
      try { updateConfig = JSON.parse((await fs.readFile(path.join(process.resourcesPath, 'update-config.json'), 'utf8')).replace(/^\uFEFF/, '')); }
      catch (error) { if (error.code !== 'ENOENT') updateConfig = { owner: 'invalid configuration', repo: '' }; }
    }
    updater = new UpdateService({
      currentVersion: app.getVersion(), config: updateConfig,
      cacheDirectory: path.join(app.getPath('userData'), 'updates'),
      enabled: app.isPackaged && process.platform === 'win32' && process.arch === 'x64' && !demo,
      autoCheck: state.settings.updateAutoCheck,
      launchInstaller: (filename, args) => new Promise((resolve, reject) => {
        const child = spawn(filename, args, { shell: false, detached: true, stdio: 'ignore', windowsHide: false });
        child.once('error', reject);
        child.once('spawn', () => { child.unref(); resolve(); });
      })
    });
    updater.on('state', payload => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('uninstallr:update-event', payload);
    });
    helper = new HelperClient({ root, resourcesPath: process.resourcesPath, packaged: app.isPackaged, demo });
    helperStartup = helper.start();
    helperStartup.catch(error => { startupError = error.message; });
    queue = new UninstallQueue({
      demo,
      execute: params => helper.request('execute', params, 0),
      record: result => state.append(result)
    });
    queue.on('event', payload => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('uninstallr:queue-event', payload);
    });
    registerHandlers();
    await createWindow();
    const automaticUpdate = () => {
      if (!quitting && !busy && !confirmationOpen && !queue.running && updater.getState().autoCheck) {
        updater.check().catch(() => {});
      }
    };
    updateStartupTimer = setTimeout(automaticUpdate, 10000);
    updateInterval = setInterval(automaticUpdate, 6 * 60 * 60 * 1000);
    updateStartupTimer.unref();
    updateInterval.unref();
  }).catch(error => {
    dialog.showErrorBox('Uninstallr could not start', error.message || String(error));
    app.quit();
  });
  app.on('before-quit', event => {
    if (queue?.running || confirmationOpen) { event.preventDefault(); return; }
    quitting = true;
    clearTimeout(updateStartupTimer);
    clearInterval(updateInterval);
    updater?.dispose();
    helper?.close();
  });
  app.on('window-all-closed', () => app.quit());
}
