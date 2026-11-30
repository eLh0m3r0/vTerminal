// Post-install fix-ups that keep `npm install` sufficient for a working checkout:
//  1. node-pty's prebuilt `spawn-helper` ships without the executable bit, which makes every
//     pty spawn fail with "posix_spawnp failed". Restore it.
//  2. Build our tiny Node-API addon (native/vtnative). Node-API is ABI-stable, so the same
//     binary loads in plain Node (tests, the packaged daemon) and in Electron's node mode. Always rebuilt
//     here; `build`, `dev` and `test` rebuild it when its sources changed (ensure-native.mjs).
//  3. Fetch the Electron binary. Since Electron 45 the package has no install script and
//     downloads lazily on the first `require('electron')`; in a fresh checkout that happens in
//     several Playwright workers at once (racing on node_modules/electron/dist) or not at all
//     for `npm run package`. Fetching it here makes `npm ci` sufficient again.
import { chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ensureNative } from './ensure-native.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const prebuilds = join(root, 'node_modules', 'node-pty', 'prebuilds');
if (existsSync(prebuilds)) {
  for (const platform of readdirSync(prebuilds)) {
    const helper = join(prebuilds, platform, 'spawn-helper');
    if (existsSync(helper)) chmodSync(helper, 0o755);
  }
}

try {
  ensureNative({ force: true });
} catch {
  console.error('postinstall: building native/vtnative failed');
  process.exit(1);
}

const electronDir = join(root, 'node_modules', 'electron');
const electronInstall = join(electronDir, 'install.js');
const installed = (() => {
  try {
    const executable = readFileSync(join(electronDir, 'path.txt'), 'utf8');
    return existsSync(join(electronDir, 'dist', executable));
  } catch {
    return false;
  }
})();
if (existsSync(electronInstall) && !installed) {
  const electron = spawnSync(process.execPath, [electronInstall], {
    cwd: electronDir,
    stdio: 'inherit',
  });
  if (electron.status !== 0) {
    console.error('postinstall: downloading the Electron binary failed');
    process.exit(electron.status ?? 1);
  }
}
