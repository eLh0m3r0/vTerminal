/**
 * Review finding #37: a failure reaches the user as a localised reason; the raw (English,
 * technical) message is only the secondary line.
 */
import { chmodSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test } from './helpers/test';
import { launchApp, launchWithWorkspace } from './helpers/app';

test('a failed settings write says why in Czech, with the raw error only as detail', async () => {
  const vt = await launchWithWorkspace({ settings: { language: 'cs' } });
  try {
    const { page, home } = vt;
    await page.keyboard.press('Meta+,');
    await expect(page.locator('.settings')).toBeVisible();
    await page.locator('.settings__section[data-section="terminal"]').click();
    // settings.json is written atomically next to itself: a read-only home makes that fail.
    chmodSync(home, 0o500);
    await page.locator('[data-setting="terminal.copyOnSelect"]').getByRole('switch').click();
    const toast = page.locator('.toast--error', { hasText: 'terminal.copyOnSelect' });
    await expect(toast.locator('.toast__text')).toContainText(
      'se nepodařilo uložit: přístup odepřen',
    );
    await expect(toast.locator('.toast__text')).not.toContainText('EACCES');
    await expect(toast.locator('.toast__detail')).toContainText('EACCES');
  } finally {
    chmodSync(vt.home, 0o700);
    await vt.dispose();
  }
});

test('an outdated native addon: the terminal and the toast say in Czech how to fix it', async () => {
  // node-pty's addon loads but exports none of vtnative's functions, like a binary built before
  // its sources gained new ones.
  const vt = await launchWithWorkspace({
    settings: { language: 'cs' },
    env: { VTERM_NATIVE_ADDON: resolve('node_modules/node-pty/prebuilds/darwin-arm64/pty.node') },
    waitForPrompt: false,
  });
  try {
    const { page } = vt;
    const fix =
      'nativní modul (vtnative) chybí nebo je zastaralý; sestavte ho znovu příkazem „npm run build“ nebo „npm ci“';
    const failure = page.locator('.terminal-item__failure');
    await expect(failure.locator('p').first()).toHaveText(`Terminál se nepodařilo spustit: ${fix}`);
    await expect(failure.locator('.terminal-item__detail')).toContainText(
      'does not export peerUid, processCwd, foregroundPgid, trashItem, copyXattrs, fileFlags, setFileFlags',
    );
    const toast = page.locator('.toast--error', { hasText: 'Služba relací není dostupná' });
    await expect(toast.locator('.toast__text')).toHaveText(`Služba relací není dostupná: ${fix}`);
  } finally {
    await vt.dispose();
  }
});

test('toasts leave after 5 s in a focused window, and an overdue one at once when the window comes back (A13)', async () => {
  const vt = await launchApp();
  try {
    const { app, page } = vt;
    await page.getByText('No workspaces yet').waitFor();
    const notify = (id: string): Promise<void> =>
      app.evaluate(({ BrowserWindow }, noticeId) => {
        BrowserWindow.getAllWindows()[0]?.webContents.send('vterm:app:notice', {
          id: noticeId,
          level: 'info',
          key: 'notices.stateRepaired',
          params: { file: noticeId },
        });
      }, id);
    // Real time, focused window: shown, then gone after its 5 s.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.focus());
    const started = Date.now();
    await notify('first.json');
    const first = page.locator('.toast', { hasText: 'first.json' });
    await expect(first).toBeVisible();
    await expect(first).toBeHidden({ timeout: 15_000 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(4500);

    // Visible but not focused (another app in front): the same.
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.blur());
    const blurred = Date.now();
    await notify('unfocused.json');
    const unfocused = page.locator('.toast', { hasText: 'unfocused.json' });
    await expect(unfocused).toBeVisible();
    await expect(unfocused).toBeHidden({ timeout: 15_000 });
    expect(Date.now() - blurred).toBeGreaterThanOrEqual(4500);

    // A window whose timers did not run (hidden or covered, throttled): the toast's time passes
    // without its timer firing; when the window is focused again it is gone at once.
    // (The page's clock stands still: no timer fires on its own.)
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    await notify('second.json');
    const second = page.locator('.toast', { hasText: 'second.json' });
    await expect(second).toBeVisible();
    await page.clock.setSystemTime(now + 61_000);
    // Toast deadlines use the monotonic clock (round 3, N14): a minute passes there too, still
    // without any timer firing.
    await page.evaluate(() => {
      const paused = performance.now.bind(performance);
      performance.now = () => paused() + 61_000;
    });
    await expect(second).toBeVisible();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(second).toBeHidden();
  } finally {
    await vt.dispose();
  }
});
