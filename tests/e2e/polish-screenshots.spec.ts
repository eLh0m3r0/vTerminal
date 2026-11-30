/**
 * Generates docs/screenshots/polish/*.png (npm run screenshots): the polished workbench — a 2×2
 * split with the explorer and its footer, 20 tabs, the empty workspace, Settings (two sections),
 * the usage popover, the add-SSH-workspace dialog, palette and search — dark and light, Czech;
 * and the workbench under each of the 16 built-in themes (themes/<id>.png). Fixture folders only.
 *
 * POLISH_OUT (an absolute folder) takes iteration shots elsewhere; POLISH_RUNS ("dark-en,…")
 * picks other runs; POLISH_THEMES=0 skips the theme sweep.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { answerNextMenu, createHome, launchApp, repoRoot, waitForPrompt } from './helpers/app';
import { applyTheme, assertThemeApplied, launchSweep, THEMES } from './helpers/themeSweep';
import { createUsageHomes } from './helpers/usage';

const out = process.env.POLISH_OUT ?? join(repoRoot, 'docs', 'screenshots', 'polish');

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

const README = [
  '# Release dashboard',
  '',
  'Ships **next** week. Track the rollout in `docs/rollout.md`.',
  '',
  '```ts',
  "export const title = 'Release dashboard';",
  'export function count(items: readonly string[]): number {',
  '  return items.length;',
  '}',
  '```',
  '',
].join('\n');

function project(home: string, name: string, branch: string, dirty: boolean): string {
  const dir = join(home, name);
  mkdirSync(join(dir, 'src', 'components'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  writeFileSync(join(dir, 'README.md'), README);
  writeFileSync(join(dir, 'src', 'app.ts'), 'export const app = 1;\n');
  writeFileSync(join(dir, 'src', 'components', 'Chart.tsx'), 'export const Chart = null;\n');
  writeFileSync(join(dir, 'docs', 'rollout.md'), '# Rollout\n');
  writeFileSync(join(dir, 'package.json'), '{ "name": "x" }\n');
  writeFileSync(join(dir, 'tsconfig.json'), '{}\n');
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  if (dirty) writeFileSync(join(dir, 'src', 'app.ts'), 'export const app = 2;\n');
  return dir;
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

const COLORS = ['blue', 'green', 'purple', 'orange', 'pink'];
const NAMES = [
  ['vterminal', 'main', true, 4],
  ['customer-portal-frontend-redesign-2026', 'feature/very-long-branch-name', false, 20],
  ['api', 'fix/login', true, 2],
  ['infrastructure-terraform-modules', 'main', false, 0],
  ['docs', 'main', false, 2],
] as const;

function terminal(id: string, folder: string): object {
  return {
    type: 'pane',
    id: `p${id}`,
    items: [{ id: `i${id}`, type: 'terminal', props: { sessionId: `s${id}`, cwd: folder } }],
    activeItemId: `i${id}`,
  };
}

function split2x2(id: string, folder: string): object {
  return {
    type: 'split',
    id: `split${id}`,
    direction: 'row',
    sizes: [0.5, 0.5],
    children: [
      {
        type: 'split',
        id: `splitL${id}`,
        direction: 'column',
        sizes: [0.5, 0.5],
        children: [terminal(id, folder), terminal(`${id}b`, folder)],
      },
      {
        type: 'split',
        id: `splitR${id}`,
        direction: 'column',
        sizes: [0.5, 0.5],
        children: [
          {
            type: 'pane',
            id: `pe${id}`,
            items: [
              {
                id: `ie${id}`,
                type: 'editor',
                props: { path: join(folder, 'README.md'), preview: false },
              },
            ],
            activeItemId: `ie${id}`,
          },
          terminal(`${id}c`, folder),
        ],
      },
    ],
  };
}

function stateWith(folders: readonly string[]): string {
  const workspaces = folders.map((folder, index) => {
    const count = NAMES[index]?.[3] ?? 1;
    const tabs = Array.from({ length: count }, (_, tab) => {
      const id = `${index}-${tab}`;
      const layout = index === 0 && tab === 0 ? split2x2(id, folder) : terminal(id, folder);
      return { id: `t${id}`, layout, activePaneId: `p${id}` };
    });
    return {
      id: `w${index}`,
      name: folder.split('/').pop(),
      color: COLORS[index % COLORS.length],
      kind: 'local',
      root: folder,
      tabs,
      activeTabId: tabs[0]?.id ?? null,
      collapsed: index === 1 || index >= 3,
    };
  });
  return JSON.stringify({
    version: 2,
    workspaces,
    activeWorkspaceId: 'w0',
    leftSidebar: { width: 260, collapsed: false },
    rightSidebar: { width: 260, visible: true },
    window: { bounds: null, maximized: false, fullscreen: false },
    terminalZoom: 0,
  });
}

function writeLimits(home: string): void {
  mkdirSync(join(home, 'usage'), { recursive: true });
  const s = (ms: number): number => Math.round(ms / 1000);
  writeFileSync(
    join(home, 'usage', 'claude-limits.json'),
    JSON.stringify({
      captured_at: s(Date.now() - 60_000),
      rate_limits: {
        five_hour: { used_percentage: 68, resets_at: s(Date.now() + 22 * 60_000) },
        seven_day: {
          used_percentage: 19,
          resets_at: s(Date.now() + (6 * 24 + 13) * 3_600_000),
        },
      },
    }),
  );
}

function sshConfig(home: string): string {
  const file = join(home, 'ssh_config');
  writeFileSync(
    file,
    [
      'Host api-server',
      '  HostName 192.0.2.10',
      '  User deploy',
      'Host staging',
      '  HostName 192.0.2.20',
      'Host build-mac',
      '  HostName 192.0.2.30',
      '',
    ].join('\n'),
  );
  return file;
}

const settle = (page: Page): Promise<void> => page.waitForTimeout(400);

const RUNS = (process.env.POLISH_RUNS ?? 'dark-cs,light-cs')
  .split(',')
  .map((run) => run.split('-') as ['dark' | 'light', 'en' | 'cs']);

for (const [scheme, language] of RUNS) {
  const tag = `${scheme}-${language}`;
  test(`polish screens (${tag})`, async () => {
    test.setTimeout(240_000);
    mkdirSync(out, { recursive: true });
    const home = createHome();
    const folders = NAMES.map(([name, branch, dirty]) => project(home, name, branch, dirty));
    const usage = createUsageHomes(join(home, 'agents'));
    writeLimits(home);
    const vt = await launchApp({
      home,
      stateFile: stateWith(folders),
      env: { ...usage.env, VTERM_SSH_CONFIG: sshConfig(home) },
      settings: { 'appearance.colorScheme': scheme, language },
    });
    try {
      const { app, page } = vt;
      const shot = async (name: string): Promise<void> => {
        await settle(page);
        await page.screenshot({ path: join(out, `${name}-${tag}.png`) });
      };
      const rows = page.locator('.sidebar__tree .sidebar-workspace__row');
      await windowSize(app, page, 1280, 800);
      await waitForPrompt(page);
      await expect(page.locator('.cm-content').first()).toContainText('Release dashboard');
      await expect(page.locator('.usage-button [data-tool="claude"]')).toContainText('68', {
        timeout: 15_000,
      });
      await page.locator('.xterm').first().click();
      await shot('workbench');

      // Explorer: a folder open, a file selected (footer shows its path and the count).
      const explorer = page.locator('.explorer');
      await explorer.getByText('src', { exact: true }).first().click();
      await explorer.getByText('components', { exact: true }).first().click();
      await explorer.getByText('app.ts', { exact: true }).first().click();
      await shot('explorer');

      await settle(page);
      const bar = await page.locator('.status-bar').boundingBox();
      if (bar)
        await page.screenshot({
          path: join(out, `usage-status-item-${tag}.png`),
          clip: { x: bar.x + bar.width - 640, y: bar.y - 8, width: 640, height: bar.height + 8 },
        });
      await page.locator('.usage-button').click();
      const popover = page.locator('.usage');
      await expect(popover).toBeVisible();
      await shot('usage');
      const box = await popover.boundingBox();
      if (box)
        await page.screenshot({
          path: join(out, `usage-popover-${tag}.png`),
          clip: { x: box.x - 16, y: box.y - 16, width: box.width + 32, height: box.height + 48 },
        });
      await page.keyboard.press('Escape');

      await page.keyboard.press('Shift+Meta+P');
      await expect(page.locator('.palette')).toBeVisible();
      await page.keyboard.type('split');
      await shot('palette');
      await page.keyboard.press('Escape');

      await page.keyboard.press('Shift+Meta+F');
      await expect(page.locator('.search-view input').first()).toBeFocused();
      await page.keyboard.type('Release');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(600);
      await shot('search');

      await rows.nth(1).click();
      await waitForPrompt(page);
      await shot('tabs-20');
      await rows.nth(3).click();
      await shot('empty');

      await rows.nth(0).click();
      await answerNextMenu(app, 'ssh');
      await page.locator('.sidebar__section-header button').last().click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await shot('add-ssh');
      await page.keyboard.press('Escape');
      await expect(dialog).toBeHidden();

      await page.keyboard.press('Meta+,');
      await expect(page.locator('.settings')).toBeVisible();
      await shot('settings');
      await page.locator('.settings__section[data-section="appearance"]').click();
      await shot('settings-appearance');
      await page.locator('.settings__section[data-section="terminal"]').click();
      await shot('settings-terminal');
      await page.keyboard.press('Escape');
      await expect(page.locator('.settings')).toBeHidden();

      await windowSize(app, page, 860, 600);
      await shot('narrow');
    } finally {
      await vt.dispose();
    }
  });
}

test('the workbench under every built-in theme (polish)', async () => {
  test.skip(process.env.POLISH_THEMES === '0', 'theme sweep skipped');
  test.setTimeout(180_000);
  mkdirSync(join(out, 'themes'), { recursive: true });
  const vt = await launchSweep();
  try {
    for (const theme of THEMES) {
      await applyTheme(vt.page, theme);
      await assertThemeApplied(vt.page, theme);
      await settle(vt.page);
      await vt.page.screenshot({ path: join(out, 'themes', `${theme.id}.png`) });
    }
  } finally {
    await vt.dispose();
  }
});
