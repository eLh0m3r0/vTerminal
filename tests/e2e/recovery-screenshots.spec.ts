/**
 * Review-1 screenshots (docs/screenshots/review1/*.png): sessions that no layout showed, recovered
 * into their own workspace with the notice, in dark and light. Run with `npm run screenshots`;
 * not part of `npm run e2e` (persistence.spec.ts tests the behaviour).
 */
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../src/daemon/client';
import { endDaemon, launchWithWorkspace, repoRoot, terminalText } from './helpers/app';

const out = join(repoRoot, 'docs', 'screenshots', 'review1');

for (const scheme of ['dark', 'light'] as const) {
  test(`recovered sessions in ${scheme} mode`, async () => {
    mkdirSync(out, { recursive: true });
    const settings = { 'appearance.colorScheme': scheme };
    const first = await launchWithWorkspace({ settings });
    const { home } = first;
    try {
      await expect.poll(() => existsSync(homeLayout(home).socket)).toBe(true);
      const client = await DaemonClient.connect(homeLayout(home).socket);
      for (const id of ['orphanA', 'orphanB']) {
        await client.request('create', {
          id,
          spec: {
            file: '/bin/sh',
            args: ['-c', `echo "${id}: still running"; exec cat`],
            cwd: '/',
            env: { PATH: '/usr/bin:/bin' },
            cols: 80,
            rows: 24,
          },
          scrollback: 100,
        });
      }
      client.close();
      await first.quit();
      const second = await launchWithWorkspace({ home, settings });
      try {
        const { page, app } = second;
        await app.evaluate(({ BrowserWindow }) => {
          BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 60, width: 1280, height: 800 });
        });
        const toast = page.locator('.toast').filter({ hasText: 'Recovered sessions' });
        await expect(toast).toBeVisible();
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(out, `recovered-notice-${scheme}.png`) });
        await toast.getByRole('button', { name: 'Show' }).click();
        await expect.poll(() => terminalText(page)).toContain('still running');
        await page.waitForTimeout(300);
        await page.screenshot({ path: join(out, `recovered-workspace-${scheme}.png`) });
      } finally {
        await second.quit();
      }
    } finally {
      await endDaemon(home);
    }
  });
}
