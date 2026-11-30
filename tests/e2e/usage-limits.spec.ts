/**
 * Claude Code limits in percent . Everything
 * happens against fixture homes: a fixture CLAUDE_CONFIG_DIR with its own settings.json and the
 * hook's output file written by the test into the temporary VTERM_HOME. The real ~/.claude is
 * never involved.
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from './helpers/test';
import { createHome, launchWithWorkspace } from './helpers/app';
import { createUsageHomes } from './helpers/usage';

function writeLimits(home: string, capturedAtMs: number): void {
  mkdirSync(join(home, 'usage'), { recursive: true });
  const inSeconds = (ms: number): number => Math.round(ms / 1000);
  writeFileSync(
    join(home, 'usage', 'claude-limits.json'),
    JSON.stringify({
      captured_at: inSeconds(capturedAtMs),
      rate_limits: {
        five_hour: { used_percentage: 42, resets_at: inSeconds(Date.now() + 3_600_000) },
        seven_day: { used_percentage: 96, resets_at: inSeconds(Date.now() + 86_400_000) },
        seven_day_fable: { used_percentage: 81, resets_at: inSeconds(Date.now() + 86_400_000) },
      },
    }),
  );
}

test('status item shows 5h and weekly percentages with warning levels; popover lists every window', async () => {
  const home = createHome();
  const usage = createUsageHomes(join(home, 'agents'));
  writeLimits(home, Date.now() - 60_000);
  const vt = await launchWithWorkspace({ home, env: usage.env, settings: { language: 'en' } });
  try {
    const { page } = vt;
    const item = page.locator('.usage-button');
    const claude = item.locator('[data-tool="claude"]');
    // Each percentage is followed by the time until its window resets (1 h and 1 day away).
    await expect(claude).toHaveText(/^Claude 5h 42% (59m|1h) · 7d 96% (23h 59m|1d)$/, {
      timeout: 15_000,
    });
    await expect(claude.locator('.usage-button__reset')).toHaveCount(2);
    // Chips: the window's key, its percentage in the state's colour, a meter, the countdown.
    await expect(claude.locator('.usage-window__key')).toHaveText(['5h ', '7d ']);
    await expect(claude.locator('.usage-button__value[data-level="critical"]')).toHaveText('96%');
    await expect(claude.locator('.usage-window__meter')).toHaveCount(2);
    await expect(item).toHaveAttribute(
      'aria-label',
      /5-hour limit 42 percent, resets in .*weekly limit 96 percent, resets in /,
    );
    await expect(item.locator('[data-tool="codex"]')).toHaveText(
      /^Codex 5h 42% (1h 59m|2h) · 7d 18% (2d 23h|3d)$/,
    );
    await item.click();
    const popover = page.getByRole('dialog', { name: 'Usage' });
    // Model-specific windows ("Week · Fable") are left out: the 5-hour and the weekly limit.
    await expect(popover.locator('[data-tool="claude"]').getByRole('meter')).toHaveCount(2);
    await expect(popover).not.toContainText('Fable');
    // Pace: a marker on each bar, one muted line under it, the header's update time and Refresh.
    await expect(popover.locator('[data-tool="claude"] .usage__pace-marker')).toHaveCount(2);
    await expect(popover.locator('[data-tool="claude"] .usage__pace').first()).toContainText(
      /pace/,
    );
    await expect(popover.locator('[data-usage-updated]')).toBeVisible();
    // The explanation is there on demand, not in the default view.
    await expect(popover).not.toContainText('Even-pace line');
    await popover.getByRole('button', { name: 'About the even-pace line' }).click();
    await expect(popover.getByRole('note')).toContainText('Even-pace line');
    await expect(popover.getByRole('note')).toContainText('Nothing is sent anywhere');
    await popover.getByRole('button', { name: 'Refresh' }).click();
    await expect(popover.getByRole('button', { name: 'Refresh' })).toBeEnabled();
    await expect(popover).toContainText('Last reported by Claude Code at');
    await page.keyboard.press('Escape');
    // Tokens instead of percentages, per tool.
    await page.evaluate(() =>
      (
        window as unknown as {
          vterm: { settings: { set: (k: string, v: unknown) => Promise<unknown> } };
        }
      ).vterm.settings.set('usage.claudeDisplay', 'tokens'),
    );
    await expect(claude).toHaveText('Claude 527K');
  } finally {
    await vt.dispose();
  }
});

test('stale limits fall back to tokens and the popover offers "Show limits in %…"', async () => {
  const home = createHome();
  const usage = createUsageHomes(join(home, 'agents'));
  writeLimits(home, Date.now() - 7 * 3_600_000);
  const vt = await launchWithWorkspace({ home, env: usage.env, settings: { language: 'en' } });
  try {
    const { page } = vt;
    const item = page.locator('.usage-button');
    await expect(item.locator('[data-tool="claude"]')).toHaveText('Claude 527K', {
      timeout: 15_000,
    });
    await item.click();
    const popover = page.getByRole('dialog', { name: 'Usage' });
    await expect(popover.locator('[data-limits-hint]')).toBeVisible();
    await popover.getByRole('button', { name: 'Show limits in %…' }).click();
    await expect(page.getByRole('switch', { name: 'Show Claude Code limits (%)' })).toBeVisible();
    // The Settings sheet opened right at that panel, marked.
    await expect(page.locator('[data-settings-panel="claudeBridge"]')).toHaveAttribute(
      'data-linked',
      'true',
    );
  } finally {
    await vt.dispose();
  }
});

test('settings toggle installs and restores the status line in the fixture Claude config only', async () => {
  const home = createHome();
  const usage = createUsageHomes(join(home, 'agents'));
  const configFile = join(usage.env.CLAUDE_CONFIG_DIR ?? '', 'settings.json');
  const previous = { type: 'command', command: 'echo previous-line' };
  writeFileSync(configFile, JSON.stringify({ keep: [1], statusLine: previous }, null, 2) + '\n');
  const vt = await launchWithWorkspace({ home, env: usage.env, settings: { language: 'en' } });
  try {
    const { page } = vt;
    await page.keyboard.press('Meta+,');
    await page.locator('.settings__section[data-section="agents"]').click();
    const toggle = page.getByRole('switch', { name: 'Show Claude Code limits (%)' });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    // Reading the state never writes.
    expect(
      (JSON.parse(readFileSync(configFile, 'utf8')) as { statusLine: unknown }).statusLine,
    ).toEqual(previous);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'true');
    const installed = JSON.parse(readFileSync(configFile, 'utf8')) as {
      keep: number[];
      statusLine: { command: string };
    };
    expect(installed.keep).toEqual([1]);
    expect(installed.statusLine.command).toContain('claude-status-hook.sh');
    expect(installed.statusLine.command).toContain(join(home, 'usage'));
    // A backup of the original sits next to the config; the previous line is kept in the sidecar.
    const backups = readdirSync(dirname(configFile)).filter((f) => f.endsWith('.bak'));
    expect(backups).toHaveLength(1);
    expect(
      (
        JSON.parse(readFileSync(join(dirname(configFile), backups[0] ?? ''), 'utf8')) as {
          statusLine: unknown;
        }
      ).statusLine,
    ).toEqual(previous);
    expect(readFileSync(join(home, 'usage', 'claude-prev-command'), 'utf8')).toBe(
      'echo previous-line',
    );
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(
      (JSON.parse(readFileSync(configFile, 'utf8')) as { statusLine: unknown }).statusLine,
    ).toEqual(previous);
  } finally {
    await vt.dispose();
  }
});

test('an invalid Claude config is reported and never touched', async () => {
  const home = createHome();
  const usage = createUsageHomes(join(home, 'agents'));
  const configFile = join(usage.env.CLAUDE_CONFIG_DIR ?? '', 'settings.json');
  writeFileSync(configFile, '{ not json');
  const vt = await launchWithWorkspace({ home, env: usage.env, settings: { language: 'en' } });
  try {
    const { page } = vt;
    await page.keyboard.press('Meta+,');
    await page.locator('.settings__section[data-section="agents"]').click();
    await expect(page.locator('[data-bridge-message]')).toContainText('not valid JSON');
    await expect(page.locator('.claude-bridge')).toHaveAttribute('data-bridge-state', 'unreadable');
    await expect(page.getByRole('switch', { name: 'Show Claude Code limits (%)' })).toBeDisabled();
    expect(readFileSync(configFile, 'utf8')).toBe('{ not json');
    expect(readdirSync(dirname(configFile)).filter((f) => f.endsWith('.bak'))).toHaveLength(0);
  } finally {
    await vt.dispose();
  }
});
