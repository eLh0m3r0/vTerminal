/**
 * Track M2d screenshots (docs/screenshots/M2d/*.png): settings sections, theme gallery and
 * editor, command palette, agent indicators and the attention list, in dark and light.
 * Run with `npm run screenshots`; not part of `npm run e2e`.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { installFakeAgents } from './helpers/agents';
import {
  answerNextMenu,
  launchWithWorkspace,
  repoRoot,
  runInTerminal,
  waitForPrompt,
} from './helpers/app';

const out = join(repoRoot, 'docs', 'screenshots', 'M2d');

async function section(page: Page, id: string): Promise<void> {
  await page.locator(`.settings__section[data-section="${id}"]`).click();
  await page.locator('.settings__content').evaluate((element) => element.scrollTo({ top: 0 }));
  await page.waitForTimeout(250);
}

for (const scheme of ['dark', 'light'] as const) {
  test(`M2d screens in ${scheme} mode`, async () => {
    mkdirSync(out, { recursive: true });
    const vt = await launchWithWorkspace({
      settings: {
        'appearance.colorScheme': scheme,
        'agents.waitingAfterSeconds': 2,
        'notifications.enabled': false,
      },
    });
    try {
      const { page, app } = vt;
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 60, width: 1440, height: 900 });
      });
      const shot = (name: string): Promise<Buffer> =>
        page.screenshot({ path: join(out, `${name}-${scheme}.png`) });

      // Agents: one waiting (heuristic), one asking for permission (status protocol).
      const agents = installFakeAgents(vt.home);
      await runInTerminal(page, `clear; ${agents.command('codex', 'heuristic')}`);
      await page.keyboard.press('Meta+D');
      await waitForPrompt(page, 1);
      await runInTerminal(page, `clear; ${agents.command('claude', 'protocol')}`, 1);
      await page.keyboard.press('Meta+T');
      await waitForPrompt(page);
      await page.keyboard.press('Meta+1');
      await expect(page.locator('.pane[data-agent-state="waiting"]')).toHaveCount(2, {
        timeout: 20_000,
      });
      await page.locator('.attention-button--status').click();
      await expect(page.locator('.attention')).toBeVisible();
      await page.waitForTimeout(300);
      await shot('agents');
      await page.keyboard.press('Escape');

      await page.keyboard.press('Shift+Meta+P');
      await page.keyboard.type('split');
      await page.waitForTimeout(200);
      await shot('palette');
      await page.keyboard.press('Escape');

      await page.keyboard.press('Meta+,');
      await expect(page.locator('.settings')).toBeVisible();
      await section(page, 'appearance');
      await shot('settings-appearance');
      await page
        .locator('.settings__content')
        .evaluate((element) => element.scrollTo({ top: 760 }));
      await page.waitForTimeout(150);
      await shot('settings-appearance-2');
      await section(page, 'terminal');
      await shot('settings-terminal');
      await section(page, 'keybindings');
      await shot('settings-keybindings');
      await section(page, 'agents');
      await shot('settings-agents');
      await section(page, 'privacy');
      await page.waitForTimeout(600);
      await shot('settings-privacy');
      await page.locator('.settings__search-input').fill('font');
      await page.waitForTimeout(200);
      await shot('settings-search');
      await page.locator('.settings__search-input').fill('');

      // Theme editor on a duplicated theme.
      await section(page, 'appearance');
      await answerNextMenu(app, 'duplicate');
      await page.locator('.theme-card[data-theme-id="tokyo-night"] .theme-card__more').click();
      await expect(page.locator('.theme-editor')).toBeVisible();
      await page.waitForTimeout(300);
      await shot('theme-editor');
      await page.getByRole('button', { name: 'Done' }).click();

      // Keybinding conflict prompt.
      await section(page, 'keybindings');
      await page.locator('.keybindings__search-input').fill('split');
      const split = page.locator('[data-command="pane.splitRight"]');
      await split.getByRole('button', { name: 'Add shortcut to Split Right' }).click();
      await page.keyboard.press('Meta+T');
      await expect(split.locator('.keybinding-row__message--conflict')).toBeVisible();
      await shot('keybinding-conflict');
      await split.getByRole('button', { name: 'Cancel' }).click();

      // Layout options: tab bar at the bottom, sidebars swapped, compact, dimmed panes, Czech.
      const write = (values: Record<string, unknown>): Promise<void> =>
        page.evaluate(async (entries) => {
          const bridge = (
            window as unknown as {
              vterm: { settings: { set: (k: string, v: unknown) => Promise<unknown> } };
            }
          ).vterm;
          for (const [key, value] of Object.entries(entries)) await bridge.settings.set(key, value);
        }, values);
      await page.keyboard.press('Meta+W');
      await write({
        'appearance.tabBarPosition': 'bottom',
        'appearance.workspacesSide': 'right',
        'appearance.density': 'compact',
        'appearance.inactivePaneDimming': 0.35,
        'appearance.paneHeader': 'compact',
        language: 'cs',
      });
      await page.keyboard.press('Alt+Meta+B');
      await page.waitForTimeout(500);
      await shot('layout-options');
      await page.keyboard.press('Meta+,');
      await section(page, 'agents');
      await shot('settings-agents-cs');
    } finally {
      await vt.dispose();
    }
  });
}
