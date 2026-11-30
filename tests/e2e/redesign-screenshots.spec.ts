/**
 * Generates docs/screenshots/redesign/<set>/*.png (npm run screenshots; `REDESIGN_SET=before`
 * wrote the baseline): the workbench (terminal + editor split, both sidebars, 5 tabs), 1 and 20
 * tabs, an empty workspace, the palette, quick open, settings and the narrow window — dark and
 * light, English and Czech, at 1280×800; and the workbench under each of the 16 built-in themes
 * (themes/<id>.png).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { createHome, launchApp, repoRoot, waitForPrompt } from './helpers/app';
import { applyTheme, assertThemeApplied, launchSweep, THEMES } from './helpers/themeSweep';

// REDESIGN_OUT (an absolute folder) takes iteration shots elsewhere.
const out =
  process.env.REDESIGN_OUT ??
  join(repoRoot, 'docs', 'screenshots', 'redesign', process.env.REDESIGN_SET ?? 'after');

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
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'README.md'), README);
  writeFileSync(join(dir, 'src', 'app.ts'), 'export const app = 1;\n');
  writeFileSync(join(dir, 'package.json'), '{ "name": "x" }\n');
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
  ['vterminal', 'main', true, 5],
  ['customer-portal-frontend-redesign-2026', 'feature/very-long-branch-name', false, 20],
  ['api', 'fix/login', true, 1],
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

function stateWith(folders: readonly string[]): string {
  const workspaces = folders.map((folder, index) => {
    const count = NAMES[index]?.[3] ?? 1;
    const tabs = Array.from({ length: count }, (_, tab) => {
      const id = `${index}-${tab}`;
      const layout =
        index === 0 && tab === 0
          ? {
              type: 'split',
              id: `split${id}`,
              direction: 'row',
              sizes: [0.5, 0.5],
              children: [
                terminal(id, folder),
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
              ],
            }
          : terminal(id, folder);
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
      collapsed: index >= 3,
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

const settle = (page: Page): Promise<void> => page.waitForTimeout(400);

const RUNS = [
  ['dark', 'en'],
  ['light', 'en'],
  ['dark', 'cs'],
  ['light', 'cs'],
] as const;

for (const [scheme, language] of RUNS) {
  const tag = `${scheme}-${language}`;
  test(`redesign screens (${tag})`, async () => {
    test.setTimeout(180_000);
    mkdirSync(out, { recursive: true });
    const home = createHome();
    const folders = NAMES.map(([name, branch, dirty]) => project(home, name, branch, dirty));
    const vt = await launchApp({
      home,
      stateFile: stateWith(folders),
      settings: { 'appearance.colorScheme': scheme, language },
    });
    try {
      const { app, page } = vt;
      const shot = async (name: string): Promise<void> => {
        await settle(page);
        await page.screenshot({ path: join(out, `${name}-${tag}.png`) });
      };
      await windowSize(app, page, 1280, 800);
      await waitForPrompt(page);
      await expect(page.locator('.cm-content').first()).toContainText('Release dashboard');
      await expect(page.locator('.git-badge').first()).toBeVisible();
      await shot('workbench');
      if (language === 'cs' && scheme === 'light') return;

      await page.keyboard.press('Shift+Meta+P');
      await expect(page.locator('.palette')).toBeVisible();
      await page.keyboard.type('split');
      await shot('palette');
      await page.keyboard.press('Escape');
      await page.keyboard.press('Meta+P');
      await expect(page.locator('.palette')).toBeVisible();
      await shot('quickopen');
      await page.keyboard.press('Escape');

      await page.locator('.sidebar__tree .sidebar-workspace__row').nth(1).click();
      await waitForPrompt(page);
      await shot('tabs-20');
      await page.locator('.sidebar__tree .sidebar-workspace__row').nth(2).click();
      await waitForPrompt(page);
      await shot('tabs-1');
      await page.locator('.sidebar__tree .sidebar-workspace__row').nth(3).click();
      await shot('empty');

      await page.locator('.sidebar__tree .sidebar-workspace__row').nth(0).click();
      await page.keyboard.press('Meta+,');
      await expect(page.locator('.settings')).toBeVisible();
      await shot('settings');
      await page.locator('.settings__section[data-section="appearance"]').click();
      await shot('settings-appearance');
      await page.keyboard.press('Escape');
      await expect(page.locator('.settings')).toBeHidden();

      await windowSize(app, page, 860, 600);
      await shot('narrow');
    } finally {
      await vt.dispose();
    }
  });
}

test('the workbench under every built-in theme', async () => {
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
