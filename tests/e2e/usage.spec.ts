/**
 * Usage of Claude Code and Codex in the status bar, from synthetic CLI homes: the compact item,
 * the popover (keyboard, Escape, focus return), live updates on appended lines, the settings,
 * and no item at all when neither tool has a data folder.
 */
import { join } from 'node:path';
import type { VtermBridge } from '../../src/shared/ipc/contract';
import { expect, test } from './helpers/test';
import { createHome, launchWithWorkspace } from './helpers/app';
import { appendClaudeMessage, createUsageHomes } from './helpers/usage';

test('usage item: numbers from local logs, popover, live update', async () => {
  const home = createHome();
  const usage = createUsageHomes(join(home, 'agents'));
  const vt = await launchWithWorkspace({ home, env: usage.env, settings: { language: 'en' } });
  try {
    const { page } = vt;
    const item = page.locator('.usage-button');
    // Block: (400+2000+180000+24000) + (300+4100+260000+12000) + (120+900+40000+3000) ≈ 527k.
    await expect(item.locator('[data-tool="claude"]')).toHaveText('Claude 527K', {
      timeout: 15_000,
    });
    await expect(item.locator('[data-tool="codex"]')).toHaveText(
      /^Codex 5h 42% (1h 59m|2h) · 7d 18% (2d 23h|3d)$/,
    );

    await item.focus();
    await page.keyboard.press('Enter');
    const popover = page.getByRole('dialog', { name: 'Usage' });
    await expect(popover).toBeVisible();
    await expect(popover).toBeFocused();
    await expect(popover.locator('[data-tool="claude"]')).toContainText('Current 5-hour block');
    await expect(popover.locator('[data-tool="claude"]')).toContainText('claude-haiku-5-5');
    await expect(popover.locator('[data-tool="codex"]')).toContainText('42% used');
    await expect(popover.locator('[data-tool="codex"]')).toContainText('18% used');
    await expect(popover.getByRole('meter')).toHaveCount(2);
    await expect(popover).not.toContainText('Estimated from local logs');
    await popover.getByRole('button', { name: 'About the even-pace line' }).press('Enter');
    await expect(popover.getByRole('note')).toContainText('Estimated from local logs');
    await page.keyboard.press('Escape');
    await expect(popover).toHaveCount(0);
    await expect(item).toBeFocused();

    // Claude Code writes a new message: the item follows (throttled, within a few seconds).
    appendClaudeMessage(usage.claudeFile, 'm-new', 2_000_000);
    await expect(item.locator('[data-tool="claude"]')).toHaveText('Claude 2.5M', {
      timeout: 15_000,
    });

    // Codex switched off: only Claude remains.
    await vt.page.evaluate(
      (key) => (window as unknown as { vterm: VtermBridge }).vterm.settings.set(key, false),
      'usage.codex',
    );
    await expect(item.locator('[data-tool="codex"]')).toHaveCount(0);
    await expect(item.locator('[data-tool="claude"]')).toBeVisible();
    // Usage switched off: no item.
    await vt.page.evaluate(
      (key) => (window as unknown as { vterm: VtermBridge }).vterm.settings.set(key, false),
      'usage.enabled',
    );
    await expect(item).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('no usage item when neither tool has a data folder', async () => {
  // The helpers point CLAUDE_CONFIG_DIR / CODEX_HOME at folders that do not exist.
  const vt = await launchWithWorkspace();
  try {
    await expect(vt.page.locator('.status-bar')).toBeVisible();
    // Give the deferred first read time to finish.
    await vt.page.waitForTimeout(1500);
    await expect(vt.page.locator('.usage-button')).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});
