// Renders build/icon.svg to build/icon.icns. The SVG is rasterised by Electron itself (an
// offscreen, sandboxed window loading a data: URL — no network), then sips + iconutil build the
// iconset. Run with: node scripts/make-icon.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import electronPath from 'electron';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const work = mkdtempSync(join(tmpdir(), 'vterm-icon-'));
const renderer = join(work, 'render.cjs');
writeFileSync(
  renderer,
  `const { app, BrowserWindow } = require('electron');
const { readFileSync, writeFileSync } = require('node:fs');
app.whenReady().then(async () => {
  const svg = readFileSync(${JSON.stringify(join(root, 'build/icon.svg'))}, 'utf8');
  const win = new BrowserWindow({ width: 1024, height: 1024, show: false, frame: false, transparent: true,
    webPreferences: { offscreen: true, sandbox: true, contextIsolation: true } });
  win.webContents.setZoomFactor(1);
  await win.loadURL('data:text/html,' + encodeURIComponent('<html><body style="margin:0;background:transparent">' + svg + '</body></html>'));
  await new Promise((r) => setTimeout(r, 300));
  const image = await win.webContents.capturePage({ x: 0, y: 0, width: 1024, height: 1024 });
  writeFileSync(process.argv[process.argv.length - 1], image.resize({ width: 1024, height: 1024 }).toPNG());
  app.quit();
});`,
);
const png = join(work, 'icon-1024.png');
execFileSync(electronPath, [renderer, png], { stdio: 'inherit' });
const iconset = join(work, 'icon.iconset');
mkdirSync(iconset);
for (const size of [16, 32, 128, 256, 512]) {
  execFileSync(
    'sips',
    ['-z', String(size), String(size), png, '--out', join(iconset, `icon_${size}x${size}.png`)],
    { stdio: 'ignore' },
  );
  execFileSync(
    'sips',
    [
      '-z',
      String(size * 2),
      String(size * 2),
      png,
      '--out',
      join(iconset, `icon_${size}x${size}@2x.png`),
    ],
    { stdio: 'ignore' },
  );
}
execFileSync('iconutil', ['-c', 'icns', iconset, '-o', join(root, 'build/icon.icns')]);
execFileSync('cp', [png, join(root, 'build/icon.png')]);
rmSync(work, { recursive: true, force: true });
console.log('wrote build/icon.icns and build/icon.png');
