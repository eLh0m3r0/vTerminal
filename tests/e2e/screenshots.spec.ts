/**
 * Generates docs/screenshots/*.png (npm run screenshots): a realistic window in dark and light,
 * with a three-pane split and both sidebars open. Run on demand, not part of `npm run e2e`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import {
  launchWithWorkspace,
  repoRoot,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';

const out = join(repoRoot, 'docs', 'screenshots');

const BUILD_LOG = [
  '#!/bin/sh',
  "printf '\\033[2m$\\033[0m npm run build\\n\\n'",
  "printf '\\033[36mvite\\033[0m v8.4.0 \\033[32mbuilding for production...\\033[0m\\n'",
  "printf '\\033[32m✓\\033[0m 151 modules transformed.\\n'",
  "printf 'dist/index.html            \\033[2m0.75 kB\\033[0m\\n'",
  "printf 'dist/assets/index.css     \\033[2m25.56 kB\\033[0m\\n'",
  "printf 'dist/assets/index.js     \\033[33m687.84 kB\\033[0m\\n'",
  "printf '\\033[32m✓ built in 129ms\\033[0m\\n\\n'",
  "printf '\\033[1mTests\\033[0m  \\033[32m380 passed\\033[0m (380)\\n'",
  '',
].join('\n');

const GIT_LOG = [
  '#!/bin/sh',
  "printf '\\033[33mf0e5b90\\033[0m Packaging: ad-hoc signed arm64 app\\n'",
  "printf '\\033[33m236b4f4\\033[0m E2E: security, zero network\\n'",
  "printf '\\033[33mb5a8b84\\033[0m Unit test suite, rename fix\\n'",
  "printf '\\033[33m70735e5\\033[0m Daemon follow-up info refresh\\n'",
  "printf '\\033[33m474ae3e\\033[0m Renderer app shell, terminals\\n'",
  '',
].join('\n');

for (const scheme of ['dark', 'light'] as const) {
  test(`window in ${scheme} mode`, async () => {
    mkdirSync(out, { recursive: true });
    const vt = await launchWithWorkspace({
      settings: { 'appearance.colorScheme': scheme, 'terminal.gpuAcceleration': 'off' },
    });
    try {
      const { page, app } = vt;
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 60, width: 1440, height: 900 });
      });
      writeFileSync(join(vt.project, 'build.sh'), BUILD_LOG, { mode: 0o755 });
      writeFileSync(join(vt.project, 'log.sh'), GIT_LOG, { mode: 0o755 });
      await runInTerminal(page, 'clear; ./build.sh');
      await expect.poll(() => terminalText(page)).toContain('380 passed');
      await page.keyboard.press('Meta+D');
      await waitForPrompt(page, 1);
      await runInTerminal(page, 'clear; ./log.sh', 1);
      await expect.poll(() => terminalText(page, 1)).toContain('474ae3e');
      await page.keyboard.press('Shift+Meta+D');
      await waitForPrompt(page, 2);
      await runInTerminal(page, 'clear; ls -1 /usr/share | head -6', 2);
      await page.keyboard.press('Meta+T');
      await page.keyboard.press('Meta+1');
      await page.keyboard.press('Alt+Meta+B');
      await expect(page.locator('.right-sidebar')).toBeVisible();
      await page.locator('.pane').nth(1).click();
      await page.waitForTimeout(400);
      await page.screenshot({ path: join(out, `main-${scheme}.png`) });

      // Find bar, exit overlay and collapsed rail in a second shot.
      await page.keyboard.press('Meta+B');
      await page.locator('.pane').nth(0).click();
      await page.keyboard.press('Meta+F');
      await page.keyboard.type('built');
      await runInTerminal(page, 'exit 1', 2);
      await expect(page.locator('.exit-overlay')).toBeVisible();
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(out, `details-${scheme}.png`) });
    } finally {
      await vt.dispose();
    }
  });
}

test('empty state', async () => {
  const { launchApp } = await import('./helpers/app');
  const vt = await launchApp({ settings: { 'appearance.colorScheme': 'dark' } });
  try {
    await vt.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 60, width: 1200, height: 760 });
    });
    await vt.page.getByText('No workspaces yet').waitFor();
    await vt.page.waitForTimeout(300);
    await vt.page.screenshot({ path: join(out, 'empty-dark.png') });
  } finally {
    await vt.dispose();
  }
});
