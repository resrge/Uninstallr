'use strict';

// A release's target_commitish is a tag-creation hint, not its resolved commit.
// GitHub may return a branch name and ignores the hint when the tag exists.
// Callers must supply a freshly resolved remote tag commit instead.
function display(value) {
  if (typeof value === 'string') return JSON.stringify(value.length > 160 ? value.slice(0, 160) + '...' : value);
  if (value === undefined) return '(missing)';
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return String(value);
  return Array.isArray(value) ? '(array)' : '(object)';
}

function verifyRelease(release, info, marker, files, { complete = false, published = false, tagCommit } = {}) {
  if (!release || typeof release !== 'object' || Array.isArray(release)) {
    throw new Error(`GitHub did not return release ${display(info.tag)}. Retry publication to look up the draft again; no version change is required for this lookup failure.`);
  }
  if (release.tag_name !== info.tag) {
    throw new Error(`Release tag mismatch: expected ${display(info.tag)}, received ${display(release.tag_name)}. Inspect the selected release before retrying.`);
  }
  if (!tagCommit) {
    throw new Error(`The remote tag ${display(info.tag)} is missing. Check the pushed tag before retrying publication.`);
  }
  if (tagCommit !== info.commit) {
    throw new Error(`Remote tag commit mismatch for ${display(info.tag)}: expected ${display(info.commit)}, received ${display(tagCommit)}. Inspect the tag; it must identify the source used for this build.`);
  }
  if (release.draft !== !published) {
    throw new Error(`Release state mismatch for ${display(info.tag)}: expected ${published ? 'published' : 'draft'}, received draft=${display(release.draft)}. Refresh the release before retrying.`);
  }
  if (release.prerelease !== info.prerelease) {
    throw new Error(`Release channel mismatch for ${display(info.tag)}: expected prerelease=${display(info.prerelease)}, received ${display(release.prerelease)}. Inspect the release's prerelease setting.`);
  }
  if (typeof release.body !== 'string' || !release.body.includes(marker)) {
    throw new Error(`Release build marker mismatch for ${display(info.tag)}: its notes do not identify this exact source commit and artifact set. Inspect the draft; do not replace another build's assets.`);
  }
  if (!Array.isArray(release.assets)) {
    throw new Error(`Release asset list is missing or invalid for ${display(info.tag)}. Refresh the release and retry.`);
  }

  const expected = new Map(files.map(file => [file.name, file]));
  const seen = new Set();
  for (const asset of release.assets) {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) {
      throw new Error('A release asset entry is invalid. Refresh the release and inspect its assets before retrying.');
    }
    const file = expected.get(asset.name);
    if (!file) throw new Error(`Unexpected release asset ${display(asset.name)}. Inspect the release; this build supplies only its installer, checksum, and manifest.`);
    if (seen.has(asset.name)) throw new Error(`Duplicate release asset ${display(asset.name)}. Resolve the duplicate before retrying.`);
    if (asset.state !== 'uploaded') {
      throw new Error(`Release asset ${display(asset.name)} is incomplete: state=${display(asset.state)}. Inspect the ${published ? 'published release' : 'draft upload'} before retrying.`);
    }
    if (asset.size !== file.size) {
      throw new Error(`Release asset size mismatch for ${display(asset.name)}: expected ${display(file.size)}, received ${display(asset.size)}. This asset will not be overwritten.`);
    }
    if (asset.digest !== `sha256:${file.sha256}`) {
      throw new Error(`Release asset SHA-256 mismatch for ${display(asset.name)}: expected ${display(`sha256:${file.sha256}`)}, received ${display(asset.digest)}. This asset will not be overwritten.`);
    }
    seen.add(asset.name);
  }
  if (complete && seen.size !== files.length) {
    const missing = files.filter(file => !seen.has(file.name)).map(file => display(file.name)).join(', ');
    throw new Error(`The release is missing verified assets: ${missing}. Retry publication to upload the missing files.`);
  }
  return seen;
}

module.exports = { verifyRelease };
