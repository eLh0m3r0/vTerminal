/** Generates docs/screenshots/themes/<theme id>.png (npm run screenshots): one per built-in theme. */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from './helpers/test';
import { repoRoot } from './helpers/app';
import { applyTheme, assertThemeApplied, launchSweep, THEMES } from './helpers/themeSweep';

const out = join(repoRoot, 'docs', 'screenshots', 'themes');

test('one screenshot per built-in theme', async () => {
  test.setTimeout(180_000);
  mkdirSync(out, { recursive: true });
  const vt = await launchSweep();
  try {
    for (const theme of THEMES) {
      await applyTheme(vt.page, theme);
      await assertThemeApplied(vt.page, theme);
      await vt.page.waitForTimeout(250);
      await vt.page.screenshot({ path: join(out, `${theme.id}.png`) });
    }
  } finally {
    await vt.dispose();
  }
});
