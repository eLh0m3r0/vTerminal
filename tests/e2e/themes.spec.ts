/** Every built-in theme restyles the whole window: terminal, editor, preview, diff, search, explorer. */
import { test } from './helpers/test';
import { applyTheme, assertThemeApplied, launchSweep, THEMES } from './helpers/themeSweep';

test('all 16 built-in themes apply every token to every surface', async () => {
  test.setTimeout(120_000);
  const vt = await launchSweep();
  try {
    for (const theme of THEMES) {
      await applyTheme(vt.page, theme);
      await assertThemeApplied(vt.page, theme);
    }
  } finally {
    await vt.dispose();
  }
});
