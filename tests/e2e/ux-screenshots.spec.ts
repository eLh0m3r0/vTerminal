/**
 * Generates docs/screenshots/ux/*.png (npm run screenshots): the areas reworked after UX
 * review 2 — empty state, pane placement, Settings as a tab (wide and narrow), status bar and
 * toasts, quick open and the command palette, agent tab titles, keyboard focus in the sidebar,
 * the minimum window with a sidebar overlay and a large window — in dark and light, English and
 * Czech. The narrow-pane sweep (narrow-panes.spec.ts) adds docs/screenshots/ux/narrow/.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { installFakeAgents } from './helpers/agents';
import {
  createHome,
  launchApp,
  menuCommand,
  repoRoot,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';
import { launchExplorer } from './helpers/explorer';

const out = join(repoRoot, 'docs', 'screenshots', 'ux');

const FILES = {
  'src/app.ts': [
    "import { render } from './render';",
    '',
    '/** Entry point: renders the dashboard into the page. */',
    'export function main(root: HTMLElement): void {',
    "  const title = 'Release dashboard';",
    '  render(root, { title, items: [] });',
    '}',
    '',
  ].join('\n'),
  'src/render.ts': 'export function render(): void {}\n',
  'README.md': [
    '# Release dashboard',
    '',
    'A small tool that shows **what ships next** and who reviews it.',
    '',
    '## Getting started',
    '',
    '1. Install the dependencies',
    '2. Run the dev server',
    '',
  ].join('\n'),
  'package.json': '{ "name": "dashboard" }\n',
};

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: {
      PATH: '/usr/bin:/bin',
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
  });
}

async function windowSize(app: ElectronApplication, page: Page, width: number, height: number) {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
  await page.waitForTimeout(250);
}

const settle = (page: Page): Promise<void> => page.waitForTimeout(350);

/** Quick open without relying on English labels (the Czech runs use it too). */
async function quickOpen(page: Page, name: string): Promise<void> {
  await page.keyboard.press('Meta+P');
  const input = page.locator('.palette input');
  await expect(input).toBeFocused();
  await input.fill(name);
  await expect(page.locator('.palette__option').first()).toContainText(name);
  await page.keyboard.press('Enter');
  await expect(input).toHaveCount(0);
}

for (const scheme of ['dark', 'light'] as const) {
  for (const language of ['en', 'cs'] as const) {
    const tag = `${scheme}-${language}`;

    test(`empty state and Settings without a workspace (${tag})`, async () => {
      mkdirSync(out, { recursive: true });
      const vt = await launchApp({
        settings: { 'appearance.colorScheme': scheme, language },
      });
      try {
        const { app, page } = vt;
        await windowSize(app, page, 1280, 800);
        await expect(page.locator('.empty-state')).toBeVisible();
        await settle(page);
        await page.screenshot({ path: join(out, `empty-${tag}.png`) });
      } finally {
        await vt.dispose();
      }
    });

    test(`workbench, settings, palette, toasts (${tag})`, async () => {
      mkdirSync(out, { recursive: true });
      const home = createHome();
      const project = join(home, 'project');
      const vt = await launchExplorer(FILES, {
        home,
        settings: {
          'appearance.colorScheme': scheme,
          language,
          'terminal.gpuAcceleration': 'off',
          'agents.waitingAfterSeconds': 2,
          'notifications.enabled': false,
        },
      });
      try {
        const { app, page } = vt;
        const shot = async (name: string): Promise<void> => {
          await settle(page);
          await page.screenshot({ path: join(out, `${name}-${tag}.png`) });
        };
        git(project, 'init', '-q', '-b', 'main');
        git(project, 'add', '.');
        git(project, 'commit', '-q', '-m', 'init');
        writeFileSync(join(project, 'src', 'render.ts'), 'export function render(): void {\n}\n');
        await windowSize(app, page, 1280, 800);
        await runInTerminal(page, 'clear && git log --oneline');
        await expect.poll(() => terminalText(page)).toContain('init');

        // Pane placement at 1280 px with both sidebars: the file opens beside the terminal,
        // the next one stacks in that pane.
        await quickOpen(page, 'README.md');
        await quickOpen(page, 'app.ts');
        await expect(page.locator('.pane')).toHaveCount(2);
        await expect(page.locator('.cm-content').first()).toContainText('Release dashboard');
        await shot('workbench');

        // Quick open (grouped, no query) and the palette (recent first, nothing destructive).
        await page.keyboard.press('Meta+P');
        await expect(page.locator('.palette__option').first()).toBeVisible();
        await shot('quick-open');
        await page.keyboard.press('Escape');
        await page.keyboard.press('Shift+Meta+P');
        await expect(page.locator('.palette__option').first()).toBeVisible();
        await shot('palette');
        await page.keyboard.press('Escape');

        // Settings: the app-level sheet, macOS-style rows, the theme gallery.
        await page.keyboard.press('Meta+,');
        await expect(page.locator('.settings')).toBeVisible();
        await shot('settings-general');
        await page.locator('.settings__section[data-section="appearance"]').click();
        await shot('settings-appearance');
        await page.locator('.settings__section[data-section="terminal"]').click();
        await shot('settings-terminal');
        await page.locator('.settings__section[data-section="keybindings"]').click();
        await shot('settings-keybindings');
        // Narrow window: the sections become a scrolling strip.
        await windowSize(app, page, 720, 640);
        await page.locator('.settings__section[data-section="appearance"]').click();
        await shot('settings-narrow');
        await windowSize(app, page, 1280, 800);
        await page.keyboard.press('Shift+Meta+W');

        // Agents: tab titles keep the agent's name and state.
        const agents = installFakeAgents(home);
        await page.keyboard.press('Meta+T');
        await waitForPrompt(page);
        await runInTerminal(page, `clear; ${agents.command('claude', 'protocol')}`);
        await page.keyboard.press('Meta+T');
        await waitForPrompt(page);
        await runInTerminal(page, `clear; ${agents.command('codex', 'heuristic')}`);
        await expect(page.locator('.tab__status--waiting')).toHaveCount(2, { timeout: 20_000 });
        agents.quit('codex');
        await expect(page.locator('.tab__status--done')).toHaveCount(1, { timeout: 15_000 });
        await shot('agent-tabs');

        // Toasts: the same notice twice coalesces (×2), inside the pane area.
        await page.keyboard.press('Meta+1');
        await menuCommand(app, 'editor.copyPath');
        await menuCommand(app, 'editor.copyPath');
        await expect(page.locator('.toast__count')).toBeVisible();
        await shot('toasts');

        // Keyboard: ⌃0 puts the focus on the sidebar's selected row.
        await page.keyboard.press('Control+0');
        await page.keyboard.press('ArrowUp');
        await shot('sidebar-focus');
        await page.keyboard.press('Escape');

        // Minimum window: an explicit toggle shows the explorer above the panes.
        await windowSize(app, page, 720, 420);
        await shot('min-window');
        await page.keyboard.press('Meta+B');
        await expect(page.locator('[data-sidebar-overlay="left"]')).toBeVisible();
        await shot('min-window-sidebar-overlay');
        await page.keyboard.press('Escape');

        // Large window.
        await windowSize(app, page, 1920, 1160);
        await page.keyboard.press('Meta+1');
        await shot('large');
      } finally {
        await vt.dispose();
      }
    });
  }
}
