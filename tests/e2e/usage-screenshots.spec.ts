/**
 * Generates docs/screenshots/owner-feedback/usage-*.png (npm run screenshots): the usage popover
 * over the status bar, from synthetic Claude Code / Codex homes, in dark and light, English and
 * Czech.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { createHome, launchWithWorkspace, repoRoot } from './helpers/app';
import { createUsageHomes } from './helpers/usage';

const out = join(repoRoot, 'docs', 'screenshots', 'owner-feedback');

for (const scheme of ['dark', 'light'] as const) {
  for (const language of ['en', 'cs'] as const) {
    test(`usage popover (${scheme}-${language})`, async () => {
      mkdirSync(out, { recursive: true });
      const home = createHome();
      const usage = createUsageHomes(join(home, 'agents'));
      const vt = await launchWithWorkspace({
        home,
        env: usage.env,
        settings: {
          'appearance.colorScheme': scheme,
          language,
          'terminal.gpuAcceleration': 'off',
        },
      });
      try {
        const { app, page } = vt;
        await app.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0]?.setContentSize(1100, 720);
        });
        await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1100);
        const item = page.locator('.usage-button');
        await expect(item.locator('[data-tool="codex"]')).toBeVisible({ timeout: 15_000 });
        await item.click();
        const popover = page.locator('.usage');
        await expect(popover).toBeVisible();
        await page.waitForTimeout(400);
        const box = await popover.boundingBox();
        if (!box) throw new Error('no popover');
        const x = Math.max(0, Math.floor(box.x) - 160);
        const y = Math.max(0, Math.floor(box.y) - 24);
        await page.screenshot({
          path: join(out, `usage-${scheme}-${language}.png`),
          clip: { x, y, width: 1100 - x, height: 720 - y },
        });
      } finally {
        await vt.dispose();
      }
    });
  }
}
