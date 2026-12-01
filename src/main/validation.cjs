'use strict';

function record(value, allowedKeys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('A settings object is required.');
  }
  if (Object.keys(value).some(key => !allowedKeys.includes(key))) {
    throw new Error('Unexpected request field.');
  }
  return value;
}

function appIds(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > 50) {
    throw new Error('Choose between 1 and 50 applications.');
  }
  for (const id of value) {
    if (typeof id !== 'string' || !id || id.length > 512 || /[\x00-\x1f\x7f]/.test(id)) {
      throw new Error('An application identity is invalid. Refresh the inventory.');
    }
  }
  if (new Set(value).size !== value.length) throw new Error('Duplicate applications in this request.');
  return [...value];
}

function inventoryParams(value = {}) {
  record(value, ['includeWinget']);
  if (value.includeWinget !== undefined && typeof value.includeWinget !== 'boolean') {
    throw new Error('The WinGet option must be true or false.');
  }
  return value.includeWinget === undefined ? {} : { includeWinget: value.includeWinget };
}

function planParams(value) {
  record(value, ['appIds', 'silent']);
  if (value.silent !== undefined && typeof value.silent !== 'boolean') {
    throw new Error('The silent option must be true or false.');
  }
  return { appIds: appIds(value.appIds), silent: value.silent === true };
}

function scanParams(value) {
  record(value, ['appIds']);
  return { appIds: appIds(value.appIds) };
}

function planIdParams(value) {
  record(value, ['planId']);
  if (typeof value.planId !== 'string' || !value.planId || value.planId.length > 256 || /[\x00-\x20\x7f]/.test(value.planId)) {
    throw new Error('Invalid uninstall plan. Review the selection again.');
  }
  return { planId: value.planId };
}

function reportParams(value) {
  record(value, ['kind']);
  if (!['inventory', 'history', 'leftovers'].includes(value.kind)) throw new Error('Unsupported report type.');
  return { kind: value.kind };
}

function updateParams(value) {
  record(value, ['autoCheck']);
  if (typeof value.autoCheck !== 'boolean') throw new Error('The automatic update preference must be true or false.');
  return { autoCheck: value.autoCheck };
}

function assertTrustedSender(event, webContents, rendererURL) {
  if (!webContents || webContents.isDestroyed() || event.sender !== webContents ||
      event.senderFrame !== webContents.mainFrame || event.senderFrame.url !== rendererURL) {
    throw new Error('This request did not come from the application window.');
  }
}

module.exports = { appIds, inventoryParams, planParams, scanParams, planIdParams, reportParams, updateParams, assertTrustedSender };
