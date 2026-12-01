'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { parseRepository, validateUpdateConfig, windowsVersion } = require('../src/main/update-core.cjs');

const root = path.resolve(__dirname, '..');

function helperSourceHashes(directory = path.join(root, 'helper'), prefix = '') {
  const hashes = {};
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    const relative = prefix + entry.name;
    if (entry.isDirectory() && entry.name !== '__pycache__') {
      Object.assign(hashes, helperSourceHashes(entryPath, relative + '/'));
    } else if (entry.isFile() && entry.name.endsWith('.py')) {
      hashes[relative] = createHash('sha256').update(fs.readFileSync(entryPath)).digest('hex');
    }
  }
  return hashes;
}

function helperIsCurrent(directory, version) {
  try {
    if (!fs.existsSync(path.join(directory, 'uninstallr-helper.exe'))) return false;
    const metadata = JSON.parse(fs.readFileSync(path.join(directory, 'build-info.json'), 'utf8').replace(/^\uFEFF/, ''));
    const current = helperSourceHashes();
    return metadata.version === version && metadata.pyinstaller === '6.22.3' && metadata.files &&
      Object.keys(metadata.files).length === Object.keys(current).length &&
      Object.entries(current).every(([name, hash]) => metadata.files[name] === hash);
  } catch { return false; }
}

function runPowerShell(scriptName, args = []) {
  const systemRoot = process.env.SystemRoot || process.env.WINDIR;
  if (!systemRoot) throw new Error('The Windows system directory could not be resolved.');
  const executable = path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(executable, ['-NoLogo', '-NoProfile', '-NonInteractive', '-File', path.join(__dirname, scriptName), ...args], {
    cwd: root,
    stdio: 'inherit',
    shell: false,
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${scriptName} failed (${result.status ?? result.signal}).`);
}

function companyNameFromAuthor(author) {
  const value = typeof author === 'string' ? author : author?.name;
  if (typeof value !== 'string') return 'Uninstallr';
  // npm author strings use "Name <email> (url)". Executable metadata needs
  // only the display name, without contact details or control characters.
  const name = value.split(/[<(]/, 1)[0].replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!name || /^(?:https?:\/\/|mailto:)/i.test(name) || /^[^\s@]+@[^\s@]+$/.test(name)) return 'Uninstallr';
  return name;
}

function createPackagerOptions(packageJson) {
  const numericVersion = windowsVersion(packageJson.version);
  const electronVersion = packageJson.devDependencies?.electron;
  if (!/^\d+\.\d+\.\d+$/.test(electronVersion || '')) {
    throw new Error('Pin an exact stable Electron version in package.json before packaging.');
  }
  const helperDirectory = path.join(root, 'build', 'resources', 'helper');
  const updateConfigPath = path.join(root, 'build', 'resources', 'update-config.json');
  const options = {
    dir: root,
    out: path.join(root, 'dist'),
    name: 'Uninstallr',
    executableName: 'Uninstallr',
    platform: 'win32',
    arch: 'x64',
    electronVersion,
    appVersion: packageJson.version,
    buildVersion: numericVersion,
    asar: true,
    prune: true,
    overwrite: true,
    extraResource: [helperDirectory, updateConfigPath],
    win32metadata: {
      // Packager otherwise requires package.json author to infer this field.
      CompanyName: companyNameFromAuthor(packageJson.author),
      FileDescription: 'Uninstallr desktop application',
      ProductName: 'Uninstallr',
      OriginalFilename: 'Uninstallr.exe',
    },
    // An allowlist keeps credentials, signing files, builder scripts, and source archives out.
    ignore: relative => {
      const normalized = relative.replace(/\\/g, '/').replace(/^\//, '');
      if (!normalized) return false;
      return !/^(?:package\.json$|src(?:\/|$)|assets(?:\/|$)|node_modules(?:\/|$))/.test(normalized);
    },
  };
  const icon = path.join(root, 'assets', 'uninstallr.ico');
  if (fs.existsSync(icon)) options.icon = icon;
  return options;
}

async function build() {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('Build on Windows x64 using a 64-bit Node.js installation. No Windows executable was produced.');
  }
  const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const options = createPackagerOptions(packageJson);
  const { packager } = await import('@electron/packager');
  const [helperDirectory, updateConfigPath] = options.extraResource;
  const helperExecutable = path.join(helperDirectory, 'uninstallr-helper.exe');
  if (!helperIsCurrent(helperDirectory, packageJson.version)) {
    runPowerShell('build-helper.ps1');
  }
  if (!fs.existsSync(helperExecutable)) throw new Error('The Windows helper executable was not produced.');
  if (!fs.existsSync(path.join(helperDirectory, '_internal'))) {
    throw new Error('The helper runtime directory is missing. Run npm run build:helper again.');
  }
  let updateConfig = packageJson.updates || { owner: '', repo: '', channel: 'auto' };
  if (!updateConfig.owner && !updateConfig.repo) {
    const origin = spawnSync('git', ['config', '--get', 'remote.origin.url'], { cwd: root, shell: false, windowsHide: true, encoding: 'utf8', timeout: 10000 });
    if (!origin.error && origin.status === 0) {
      try {
        const repository = parseRepository(origin.stdout.trim());
        if (repository) updateConfig = { ...repository, channel: updateConfig.channel || 'auto' };
      } catch { /* An unrelated origin is not silently used as an update server. */ }
    }
  }
  const resolvedUpdates = validateUpdateConfig(updateConfig, packageJson.version);
  if (resolvedUpdates) console.log(`GitHub update source: ${resolvedUpdates.owner}/${resolvedUpdates.repo} (${resolvedUpdates.channel})`);
  else console.warn('GitHub updates are not configured. Run npm run configure:updates -- OWNER REPOSITORY before distributing this build.');
  fs.mkdirSync(path.dirname(updateConfigPath), { recursive: true });
  fs.writeFileSync(updateConfigPath, JSON.stringify(resolvedUpdates || { owner: '', repo: '', channel: 'auto' }, null, 2) + '\n');
  const paths = await packager(options);
  if (paths.length !== 1) throw new Error('The packager did not return exactly one portable Windows application.');
  const packagedHelper = path.join(paths[0], 'resources', 'helper', 'uninstallr-helper.exe');
  if (!fs.existsSync(packagedHelper)) throw new Error('The packaged helper is missing from resources/helper.');
  const archivePath = path.join(root, 'dist', `Uninstallr-${packageJson.version}-windows-x64.zip`);
  runPowerShell('archive.ps1', ['-SourceDirectory', paths[0], '-DestinationFile', archivePath]);
  console.log(`Portable folder: ${paths[0]}`);
  console.log(`Portable ZIP: ${archivePath}`);
  console.log('This development package is unsigned. Windows validation steps are in docs/WINDOWS-VALIDATION.md.');
}

if (require.main === module) {
  build().catch((error) => {
    console.error(`Build failed: ${error.message}`);
    process.exitCode = 1;
  });
}

module.exports = { createPackagerOptions };
