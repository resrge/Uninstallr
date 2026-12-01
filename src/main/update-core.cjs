'use strict';

// Pure validation only. No network access, filesystem writes, or process launch.
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;
const VERSION_PATTERN = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;
const NUMERIC_IDENTIFIER = /^[0-9]+$/;

function parseVersion(input) {
  if (typeof input !== 'string' || input.length < 1 || input.length > 128 || input !== input.trim()) {
    throw new Error('The version must be a semantic version of at most 128 characters.');
  }
  const version = input.startsWith('v') ? input.slice(1) : input;
  const match = VERSION_PATTERN.exec(version);
  if (!match) throw new Error('The version is not valid semantic versioning.');
  const [major, minor, patch] = match.slice(1, 4).map(value => Number(value));
  if (![major, minor, patch].every(Number.isSafeInteger)) {
    throw new Error('A version number exceeds the safe integer range.');
  }
  const prerelease = match[4] ? match[4].split('.') : [];
  for (const identifier of prerelease) {
    if (!NUMERIC_IDENTIFIER.test(identifier)) continue;
    if ((identifier.length > 1 && identifier.startsWith('0')) || !Number.isSafeInteger(Number(identifier))) {
      throw new Error('Numeric prerelease identifiers must have no leading zeroes and remain within the safe integer range.');
    }
  }
  return { version, major, minor, patch, prerelease, build: match[5] ? match[5].split('.') : [] };
}

function compareParsed(left, right) {
  for (const field of ['major', 'minor', 'patch']) {
    if (left[field] !== right[field]) return left[field] < right[field] ? -1 : 1;
  }
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0;
  if (left.prerelease.length === 0) return 1;
  if (right.prerelease.length === 0) return -1;
  const count = Math.max(left.prerelease.length, right.prerelease.length);
  for (let index = 0; index < count; index++) {
    const a = left.prerelease[index];
    const b = right.prerelease[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    if (a === b) continue;
    const aNumeric = NUMERIC_IDENTIFIER.test(a);
    const bNumeric = NUMERIC_IDENTIFIER.test(b);
    if (aNumeric && bNumeric) return Number(a) < Number(b) ? -1 : 1;
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1;
    // Identifiers are ASCII by grammar; locale-sensitive ordering is incorrect here.
    return a < b ? -1 : 1;
  }
  return 0;
}

function compareVersions(a, b) {
  return compareParsed(parseVersion(a), parseVersion(b));
}

function repositoryParts(owner, repo) {
  if (typeof owner !== 'string' || owner.length < 1 || owner.length > 39 ||
      !/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9]))*$/.test(owner)) {
    throw new Error('The GitHub owner name is invalid.');
  }
  if (typeof repo !== 'string' || repo.length < 1 || repo.length > 100 ||
      !/^[A-Za-z0-9_.-]+$/.test(repo) || repo === '.' || repo === '..') {
    throw new Error('The GitHub repository name is invalid.');
  }
  return { owner, repo };
}

function parseRepository(value) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return null;
  if (typeof value !== 'string' || value.length > 2048) throw new Error('The GitHub repository must be a repository name or supported GitHub remote URL.');
  const input = value.trim();
  let match;
  if (input.startsWith('github:')) {
    match = /^github:([^/]+)\/([^/]+)$/.exec(input);
  } else if (/^https:/i.test(input)) {
    // Match the authority before URL normalization can erase an explicit port.
    match = /^https:\/\/github\.com\/([^/]+)\/([^/]+)$/i.exec(input);
  } else if (/^ssh:/i.test(input)) {
    match = /^ssh:\/\/git@github\.com\/([^/]+)\/([^/]+)$/i.exec(input);
  } else if (/^git@/i.test(input)) {
    match = /^git@github\.com:([^/]+)\/([^/]+)$/i.exec(input);
  } else {
    match = /^([^/:]+)\/([^/]+)$/.exec(input);
  }
  if (!match || /[\x00-\x20\x7f\\?#%]/.test(input)) {
    throw new Error('Use owner/repo or an HTTPS/SSH GitHub repository remote without credentials, query, fragment, port, or extra path.');
  }
  const repo = match[2].endsWith('.git') ? match[2].slice(0, -4) : match[2];
  return repositoryParts(match[1], repo);
}

function validateUpdateConfig(value, currentVersion) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('The update configuration must be an object.');
  if (Object.keys(value).some(key => !['owner', 'repo', 'channel'].includes(key))) {
    throw new Error('The update configuration contains an unsupported field.');
  }
  const owner = value.owner === undefined ? '' : value.owner;
  const repo = value.repo === undefined ? '' : value.repo;
  if (typeof owner !== 'string' || typeof repo !== 'string') throw new Error('The update owner and repository must be strings.');
  const ownerText = owner.trim();
  const repoText = repo.trim();
  const channel = value.channel === undefined ? 'auto' : value.channel;
  if (!['auto', 'preview', 'stable'].includes(channel)) throw new Error('The update channel must be auto, preview, or stable.');
  if (!ownerText && !repoText) return null;
  if (!ownerText || !repoText) throw new Error('Configure both the GitHub owner and repository before enabling updates.');
  const identity = repositoryParts(ownerText, repoText);
  const version = parseVersion(currentVersion);
  return { ...identity, channel: channel === 'auto' ? (version.prerelease.length ? 'preview' : 'stable') : channel };
}

function selectRelease(releases, currentVersion, channel) {
  if (!Array.isArray(releases)) throw new Error('GitHub did not return a release list.');
  if (!['stable', 'preview'].includes(channel)) throw new Error('Select a resolved stable or preview update channel.');
  const current = parseVersion(currentVersion);
  let selected = null;
  for (const release of releases) {
    if (!release || typeof release !== 'object' || Array.isArray(release) ||
        release.draft !== false || typeof release.prerelease !== 'boolean' ||
        typeof release.published_at !== 'string' || !Number.isFinite(Date.parse(release.published_at))) continue;
    let version;
    try { version = parseVersion(release.tag_name); } catch { continue; }
    if (channel === 'stable' && (release.prerelease || version.prerelease.length)) continue;
    if (compareParsed(version, current) <= 0) continue;
    if (!selected || compareParsed(version, selected.parsed) > 0) selected = { release, parsed: version };
  }
  return selected ? { release: selected.release, version: selected.parsed.version } : null;
}

function validAssetSize(size) {
  return Number.isSafeInteger(size) && size > 0 && size <= MAX_INSTALLER_BYTES;
}

function selectInstallerAsset(release, version) {
  const parsed = parseVersion(version);
  const expected = `Uninstallr-${parsed.version}-Setup-x64.exe`;
  if (!release || !Array.isArray(release.assets)) throw new Error('The release has no downloadable installer assets.');
  const matches = release.assets.filter(asset => asset && typeof asset === 'object' && asset.name === expected);
  if (matches.length !== 1) throw new Error('The release must contain exactly one installer with the expected version and x64 filename.');
  const asset = matches[0];
  if (asset.state !== 'uploaded' || !validAssetSize(asset.size)) {
    throw new Error('The release installer is incomplete or its size is outside the supported range.');
  }
  return asset;
}

function safePathSegment(value, label) {
  if (typeof value !== 'string' || !value || value === '.' || value === '..' ||
      /[\x00-\x20\x7f\\/%?#]/.test(value)) {
    throw new Error(`${label} is not a safe release-path segment.`);
  }
  return value;
}

function validateReleaseAssetURL(value, repository, tag, name) {
  if (!repository || typeof repository !== 'object') throw new Error('A GitHub repository is required for the release URL.');
  const identity = repositoryParts(repository.owner, repository.repo);
  safePathSegment(tag, 'The release tag');
  safePathSegment(name, 'The release asset name');
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x20\x7f\\?#]/.test(value)) {
    throw new Error('The release URL is invalid.');
  }
  const authority = /^https:\/\/github\.com(?=\/)/i.exec(value);
  if (!authority) throw new Error('Release downloads must use HTTPS on github.com without credentials or a port.');
  const rawPath = value.slice(authority[0].length);
  const rawSegments = rawPath.split('/');
  if (rawSegments.length !== 7 || rawSegments[0] !== '') throw new Error('The release URL has an unexpected path.');
  let segments;
  try { segments = rawSegments.slice(1).map(segment => decodeURIComponent(segment)); }
  catch { throw new Error('The release URL contains invalid percent encoding.'); }
  segments.forEach(segment => safePathSegment(segment, 'A release URL component'));
  if (segments[0].toLowerCase() !== identity.owner.toLowerCase() ||
      segments[1].toLowerCase() !== identity.repo.toLowerCase() ||
      segments[2] !== 'releases' || segments[3] !== 'download' ||
      segments[4] !== tag || segments[5] !== name) {
    throw new Error('The release URL does not belong to the selected repository, tag, and asset.');
  }
  // Only normalize after inspecting the original path, including dot segments.
  return new URL(value).href;
}

function normalizeSha256(value) {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return null;
  if (typeof value !== 'string') throw new Error('A SHA-256 checksum must be hexadecimal text.');
  const match = /^(?:sha256:)?([a-f0-9]{64})$/i.exec(value.trim());
  if (!match) throw new Error('The SHA-256 checksum is malformed.');
  return match[1].toLowerCase();
}

function validateManifest(manifest, { version, asset } = {}) {
  const parsed = parseVersion(version);
  if (version !== parsed.version) throw new Error('The expected manifest version must be a normalized semantic version.');
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) throw new Error('The update manifest must be a JSON object.');
  if (!asset || asset.name !== `Uninstallr-${version}-Setup-x64.exe` || !validAssetSize(asset.size)) {
    throw new Error('The expected installer asset is invalid.');
  }
  if (manifest.schemaVersion !== 1 || manifest.platform !== 'win32' || manifest.arch !== 'x64' ||
      manifest.version !== version || manifest.file !== asset.name ||
      !validAssetSize(manifest.size) || manifest.size !== asset.size) {
    throw new Error('The update manifest does not match this Windows x64 installer, version, or size.');
  }
  const checksum = normalizeSha256(manifest.sha256);
  if (!checksum) throw new Error('The update manifest has no SHA-256 checksum.');
  return checksum;
}

function windowsVersion(version) {
  const parsed = parseVersion(version);
  const last = parsed.prerelease.at(-1);
  const revision = last && NUMERIC_IDENTIFIER.test(last) ? Number(last) : 0;
  const components = [parsed.major, parsed.minor, parsed.patch, revision];
  if (components.some(component => component > 65535)) throw new Error('Windows numeric version components must be between 0 and 65535.');
  return components.join('.');
}

module.exports = {
  parseVersion, compareVersions, parseRepository, validateUpdateConfig, selectRelease,
  selectInstallerAsset, validateReleaseAssetURL, normalizeSha256, validateManifest, windowsVersion
};
