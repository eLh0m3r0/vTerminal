/**
 * Generates docs/screenshots/usage-limits/*.png (npm run screenshots): the status item, the
 * popover and Settings › Agents › Usage in English and Czech (dark), the pane header, and prints
 * the measured contrast of the warning colours on the status bar. Fixture homes only.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { createHome, launchWithWorkspace, repoRoot } from './helpers/app';
import { createUsageHomes } from './helpers/usage';

const out = join(repoRoot, 'docs', 'screenshots', 'usage-limits');

function writeLimits(
  home: string,
  five: number,
  week: number,
  fiveReset = 3_600_000,
  weekReset = 86_400_000,
): void {
  mkdirSync(join(home, 'usage'), { recursive: true });
  const s = (ms: number): number => Math.round(ms / 1000);
  writeFileSync(
    join(home, 'usage', 'claude-limits.json'),
    JSON.stringify({
      captured_at: s(Date.now() - 60_000),
      rate_limits: {
        five_hour: { used_percentage: five, resets_at: s(Date.now() + fiveReset) },
        seven_day: { used_percentage: week, resets_at: s(Date.now() + weekReset) },
      },
    }),
  );
}

async function resize(app: ElectronApplication, page: Page, width: number): Promise<void> {
  await app.evaluate(({ BrowserWindow }, w) => {
    BrowserWindow.getAllWindows()[0]?.setContentSize(w, 720);
  }, width);
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
}

for (const language of ['en', 'cs'] as const) {
  test(`usage limits screenshots (dark-${language})`, async () => {
    mkdirSync(out, { recursive: true });
    const home = createHome();
    const usage = createUsageHomes(join(home, 'agents'));
    // 22 minutes and 6 d 13 h to the resets: well under pace in the 5-hour window, over it in the week.
    writeLimits(home, 68, 19, 22 * 60_000, (6 * 24 + 13) * 3_600_000);
    const vt = await launchWithWorkspace({
      home,
      env: usage.env,
      settings: { 'appearance.colorScheme': 'dark', language, 'terminal.gpuAcceleration': 'off' },
    });
    try {
      const { app, page } = vt;
      await resize(app, page, 1100);
      const item = page.locator('.usage-button');
      await expect(item.locator('[data-tool="claude"]')).toContainText('68', { timeout: 15_000 });
      const bar = page.locator('.status-bar');
      await bar.screenshot({ path: join(out, `status-item-${language}.png`) });
      if (language === 'cs')
        await bar.screenshot({ path: join(out, 'status-item-countdown-cs.png') });
      if (language === 'en') {
        // A pane alone in its tab has no header: its actions are in the tab bar.
        await page.locator('.tab-bar').screenshot({ path: join(out, 'pane-header.png') });
        console.log('TEXT', JSON.stringify(await item.innerText()));
        await resize(app, page, 720);
        console.log('NARROW 720', JSON.stringify(await item.innerText()));
        await bar.screenshot({ path: join(out, 'status-item-narrow-en.png') });
        await resize(app, page, 1100);
      }
      await item.click();
      const popover = page.locator('.usage');
      await expect(popover).toBeVisible();
      await page.waitForTimeout(400);
      const box = await popover.boundingBox();
      if (!box) throw new Error('no popover');
      await page.screenshot({
        path: join(out, language === 'cs' ? 'popover-pace-cs.png' : `popover-${language}.png`),
        clip: { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 32 },
      });
      await page.keyboard.press('Escape');
      await page.keyboard.press('Meta+,');
      await page.locator('.settings__section[data-section="agents"]').click();
      await expect(page.locator('.claude-bridge')).toBeVisible();
      await page.locator('.claude-bridge').scrollIntoViewIfNeeded();
      await page.locator('.claude-bridge').evaluate((el) => {
        el.scrollIntoView({ block: 'start' });
      });
      await page.waitForTimeout(300);
      await page.screenshot({ path: join(out, `settings-usage-${language}.png`) });
    } finally {
      await vt.dispose();
    }
  });
}

for (const scheme of ['dark', 'light'] as const) {
  test(`usage warning contrast (${scheme})`, async () => {
    const home = createHome();
    const usage = createUsageHomes(join(home, 'agents'));
    writeLimits(home, 85, 97);
    const vt = await launchWithWorkspace({
      home,
      env: usage.env,
      settings: { 'appearance.colorScheme': scheme, 'terminal.gpuAcceleration': 'off' },
    });
    try {
      const { page } = vt;
      const claude = page.locator('.usage-button [data-tool="claude"]');
      await expect(claude).toContainText('97', { timeout: 15_000 });
      const result = await page.evaluate(() => {
        const rgb = (css: string): number[] => {
          const c = document.createElement('canvas');
          c.width = c.height = 1;
          const x = c.getContext('2d', { willReadFrequently: true });
          if (!x) throw new Error('no canvas');
          x.fillStyle = css;
          x.fillRect(0, 0, 1, 1);
          const d = x.getImageData(0, 0, 1, 1).data;
          return [d[0] ?? 0, d[1] ?? 0, d[2] ?? 0];
        };
        const lum = (v: number[]): number => {
          const [r = 0, g = 0, b = 0] = v.map((n) => {
            const s = n / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * r + 0.7152 * g + 0.0722 * b;
        };
        const ratio = (a: number[], b: number[]): number => {
          const [hi, lo] = [lum(a), lum(b)].sort((p, q) => q - p);
          return ((hi ?? 0) + 0.05) / ((lo ?? 0) + 0.05);
        };
        const bar = document.querySelector('.status-bar');
        if (!bar) throw new Error('no status bar');
        const bg = rgb(getComputedStyle(bar).backgroundColor);
        const color = (sel: string): string => {
          const el = document.querySelector(sel);
          if (!el) throw new Error(`no ${sel}`);
          return getComputedStyle(el).color;
        };
        const found: Record<string, number> = {};
        const round = (n: number): number => Math.round(n * 100) / 100;
        for (const [name, sel] of Object.entries({
          warn: '[data-level="warn"]',
          critical: '[data-level="critical"]',
          normal: '.usage-button__name',
        }))
          found[name] = round(ratio(rgb(color(sel)), bg));
        // The tinted "limit reached" background: warning at 16 % over the bar.
        const warn = rgb(color('[data-level="warn"]'));
        const tint = bg.map((v, i) => 0.84 * v + 0.16 * (warn[i] ?? 0));
        found['textOnLimitedTint'] = round(ratio(rgb(color('.status-bar')), tint));
        return found;
      });
      console.log('CONTRAST', scheme, JSON.stringify(result));
    } finally {
      await vt.dispose();
    }
  });
}
