'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const api = window.uninstallr;
  const supported = api && ['getUpdateState', 'checkForUpdates', 'installUpdate', 'setUpdatePreferences', 'onUpdateEvent'].every(name => typeof api[name] === 'function');
  const statuses = new Set(['disabled', 'not-configured', 'idle', 'checking', 'none', 'available', 'downloading', 'ready', 'installing', 'error']);
  let state = {
    status: 'disabled', currentVersion: supported ? null : 'Sample preview', repository: null, channel: 'preview',
    autoCheck: false, progress: null, downloadedBytes: 0, totalBytes: 0, version: null,
    releaseNotes: '', checkedAt: null, error: null,
    message: supported ? 'Reading this build’s update settings.' : 'App updates are available in a configured Windows package. This preview does not contact update servers.'
  };
  let operationBusy = false;
  let requestBusy = false;
  let preferenceBusy = false;
  let actionError = '';
  let lastAction = '';
  let stateEvents = 0;

  const messageOf = error => error?.message || String(error);
  const phaseBusy = () => ['checking', 'available', 'downloading', 'installing'].includes(state.status);
  const enabled = () => supported && !['disabled', 'not-configured'].includes(state.status);
  const preferenceBlocked = () => !enabled() || preferenceBusy || operationBusy || state.status === 'installing' || (requestBusy && lastAction === 'install');
  const show = (id, value) => $(id).classList.toggle('hidden', !value);
  const size = bytes => {
    if (!Number.isFinite(bytes) || bytes < 0) return null;
    return `${(bytes / (1024 * 1024)).toLocaleString(undefined, {maximumFractionDigits: 1})} MB`;
  };

  function applyState(next) {
    if (!next || typeof next !== 'object' || !statuses.has(next.status)) throw new Error('The updater returned an invalid status.');
    state = {...state, ...next};
    render();
  }

  function render() {
    const labels = {
      disabled: ['UNAVAILABLE', 'Updates are unavailable in this mode'],
      'not-configured': ['NOT CONFIGURED', 'This build has no update source'],
      idle: ['READY TO CHECK', 'Check for a newer version'],
      checking: ['CHECKING', 'Checking for updates'],
      none: ['UP TO DATE', 'You’re up to date'],
      available: ['UPDATE FOUND', `Uninstallr ${state.version || ''} is available`],
      downloading: ['DOWNLOADING', `Downloading Uninstallr ${state.version || ''}`],
      ready: ['READY TO INSTALL', `Uninstallr ${state.version || ''} is ready`],
      installing: ['RESTARTING', 'Starting the update installer'],
      error: ['CHECK REQUIRED', 'The update could not complete']
    };
    const fallback = {
      disabled: 'App updates are available in a configured Windows package.',
      'not-configured': 'The publisher has not configured a GitHub release repository for this build.',
      idle: 'Check now, or enable automatic checks and downloads.',
      checking: 'Looking for a newer release on GitHub.',
      none: 'No newer release was found for this update channel.',
      available: 'Preparing the update download. Installation waits for your approval.',
      downloading: 'You can keep using Uninstallr while the update downloads.',
      ready: 'The download is ready. Restart when you are ready to install it.',
      installing: 'Uninstallr will close so the downloaded installer can apply the update.',
      error: 'Try checking again when your connection is available.'
    };
    const [pill, heading] = labels[state.status];
    $('update-status-pill').textContent = pill;
    $('update-status-title').textContent = heading.trim();
    $('update-status-message').textContent = state.message || fallback[state.status];
    $('update-current-version').textContent = state.currentVersion || 'Not reported';
    $('update-repository').textContent = state.repository || 'Not configured';
    $('update-channel').textContent = state.channel === 'preview' ? 'Preview releases' : 'Stable releases';
    const checked = state.checkedAt ? new Date(state.checkedAt) : null;
    $('update-checked-at').textContent = checked && !Number.isNaN(checked.getTime()) ? checked.toLocaleString() : 'Not yet checked';
    $('update-auto-check').checked = state.autoCheck === true;
    $('update-auto-check').disabled = preferenceBlocked();
    $('update-check-button').disabled = !enabled() || requestBusy || preferenceBusy || phaseBusy() || operationBusy || state.status === 'ready';
    $('update-check-button').lastChild.textContent = state.status === 'checking' ? 'Checking…' : 'Check for updates';

    const ready = state.status === 'ready';
    for (const id of ['update-install-button', 'update-banner-install']) {
      show(id, ready);
      $(id).disabled = !ready || operationBusy || requestBusy || preferenceBusy;
    }
    show('update-operation-note', operationBusy && ready);

    const progress = Number.isFinite(state.progress) ? Math.max(0, Math.min(1, state.progress)) : null;
    show('update-progress-wrap', state.status === 'downloading');
    if (progress === null) $('update-progress').removeAttribute('value');
    else $('update-progress').value = progress;
    const downloaded = size(state.downloadedBytes);
    const total = size(state.totalBytes);
    const parts = [];
    if (progress !== null) parts.push(`${Math.round(progress * 100)}%`);
    if (downloaded && state.downloadedBytes > 0) parts.push(state.totalBytes > 0 ? `${downloaded} of ${total}` : `${downloaded} downloaded`);
    $('update-progress-text').textContent = parts.join(' · ') || 'Downloading…';

    const visibleError = actionError || state.error || '';
    $('update-inline-error').textContent = visibleError;
    show('update-inline-error', Boolean(visibleError));
    $('update-release-notes').textContent = typeof state.releaseNotes === 'string' ? state.releaseNotes : '';
    show('update-notes', Boolean($('update-release-notes').textContent.trim()));

    const banner = ['available', 'downloading', 'ready', 'installing'].includes(state.status) || (lastAction === 'install' && Boolean(actionError));
    show('update-banner', banner);
    if (banner) {
      $('update-banner-title').textContent = heading.trim();
      $('update-banner-message').textContent = actionError || (state.status === 'downloading'
        ? `${$('update-progress-text').textContent}. You choose when to restart and install.`
        : ready && operationBusy ? 'Finish the current operation before restarting to update.' : state.message || fallback[state.status]);
    }
  }

  async function perform(action) {
    if (requestBusy || !enabled() || operationBusy) return;
    requestBusy = true;
    lastAction = action;
    actionError = '';
    render();
    try {
      if (action === 'install') {
        if (state.status !== 'ready') return;
        const result = await api.installUpdate();
        if (!result?.started) throw new Error('The update installer did not start. Try again when Uninstallr is idle.');
        // The main process normally emits installing before returning. Keep the UI
        // from offering a second launch if that event has not arrived yet.
        if (state.status === 'ready') applyState({...state, status: 'installing', message: 'Uninstallr is closing to apply the update.'});
      } else {
        const before = stateEvents;
        const next = await api.checkForUpdates();
        if (stateEvents === before) applyState(next);
      }
    } catch (error) {
      actionError = messageOf(error);
    } finally {
      requestBusy = false;
      render();
    }
  }

  $('update-check-button').addEventListener('click', () => perform('check'));
  $('update-install-button').addEventListener('click', () => perform('install'));
  $('update-banner-install').addEventListener('click', () => perform('install'));
  $('update-auto-check').addEventListener('change', async () => {
    if (preferenceBlocked()) { render(); return; }
    const autoCheck = $('update-auto-check').checked;
    preferenceBusy = true;
    actionError = '';
    render();
    try {
      const before = stateEvents;
      const next = await api.setUpdatePreferences({autoCheck});
      // Cancellation can publish an idle state before this IPC response arrives.
      // A response snapshot must not overwrite a newer update event.
      if (stateEvents === before) applyState(next);
    }
    catch (error) { actionError = messageOf(error); }
    finally { preferenceBusy = false; render(); }
  });

  window.uninstallrUpdates = Object.freeze({
    setOperationBusy(value) {
      const next = value === true;
      if (next !== operationBusy) { operationBusy = next; render(); }
    }
  });

  render();
  if (supported) {
    const unsubscribe = api.onUpdateEvent(next => {
      try { stateEvents++; actionError = ''; applyState(next); }
      catch (error) { actionError = messageOf(error); render(); }
    });
    window.addEventListener('beforeunload', () => { if (typeof unsubscribe === 'function') unsubscribe(); }, {once: true});
    const initialEventCount = stateEvents;
    api.getUpdateState().then(next => { if (stateEvents === initialEventCount) applyState(next); }).catch(error => { actionError = messageOf(error); render(); });
  }
})();
