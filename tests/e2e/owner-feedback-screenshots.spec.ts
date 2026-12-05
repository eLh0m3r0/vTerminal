/**
 * Generates docs/screenshots/owner-feedback/*.png (npm run screenshots): the owner's hands-on
 * feedback — loose terminals, the workspace sidebar, the readable default size, Markdown views
 * in place — in dark and light, English and Czech, at 1280×800 (plus 1440×900, 1728×1117 and the
 * minimum window where they matter). The usage popover has its own spec (usage.spec.ts).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { createHome, launchApp, repoRoot, runInTerminal, waitForPrompt } from './helpers/app';

const out = join(repoRoot, 'docs', 'screenshots', 'owner-feedback');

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

/** A git project with a file, on `branch`, optionally with uncommitted changes. */
function project(home: string, name: string, branch: string, dirty: boolean): string {
  const dir = join(home, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'README.md'), `# ${name}\n\nNotes for **${name}**.\n`);
  git(dir, 'init', '-q', '-b', branch);
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'init');
  if (dirty) writeFileSync(join(dir, 'README.md'), `# ${name}\n\nChanged.\n`);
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

const COLORS = ['blue', 'green', 'purple', 'orange', 'pink', 'teal', 'red', 'yellow'];

/** state.json with one workspace (one terminal tab) per folder; the first is active. */
function stateWith(folders: readonly string[], tabsOfFirst = 1): string {
  const workspaces = folders.map((folder, index) => {
    const count = index === 0 ? tabsOfFirst : 1 + (index % 3);
    const tabs = Array.from({ length: count }, (_, tab) => ({
      id: `t${index}-${tab}`,
      layout: {
        type: 'pane',
        id: `p${index}-${tab}`,
        items: [
          {
            id: `i${index}-${tab}`,
            type: 'terminal',
            props: { sessionId: `s${index}-${tab}`, cwd: folder },
          },
        ],
        activeItemId: `i${index}-${tab}`,
      },
      activePaneId: `p${index}-${tab}`,
    }));
    return {
      id: `w${index}`,
      name: folder.split('/').pop(),
      color: COLORS[index % COLORS.length],
      kind: 'local',
      root: folder,
      tabs,
      activeTabId: tabs[0]?.id ?? null,
      collapsed: false,
    };
  });
  return JSON.stringify({
    version: 2,
    workspaces,
    activeWorkspaceId: 'w0',
    leftSidebar: { width: 260, collapsed: false },
    rightSidebar: { width: 280, visible: true },
    window: { bounds: null, maximized: false, fullscreen: false },
    terminalZoom: 0,
  });
}

const settle = (page: Page): Promise<void> => page.waitForTimeout(400);

const NAMES = [
  ['vterminal', 'main', true],
  [
    'customer-portal-frontend-redesign-2026',
    'feature/very-long-branch-name-for-the-sidebar',
    false,
  ],
  ['api', 'fix/login', true],
  ['infrastructure-terraform-modules', 'main', false],
  ['docs', 'main', false],
] as const;

for (const scheme of ['dark', 'light'] as const) {
  for (const language of ['en', 'cs'] as const) {
    const tag = `${scheme}-${language}`;

    test(`sidebar, loose terminals, sizes (${tag})`, async () => {
      mkdirSync(out, { recursive: true });
      const home = createHome();
      const folders = NAMES.map(([name, branch, dirty]) => project(home, name, branch, dirty));
      const start = join(home, 'scratch');
      mkdirSync(start, { recursive: true });
      const vt = await launchApp({
        home,
        stateFile: stateWith(folders, 2),
        settings: {
          'appearance.colorScheme': scheme,
          language,
          'terminal.newTerminalFolder': 'custom',
          'terminal.newTerminalCustomFolder': start,
        },
      });
      try {
        const { app, page } = vt;
        const shot = async (name: string): Promise<void> => {
          await settle(page);
          await page.screenshot({ path: join(out, `${name}-${tag}.png`) });
        };
        await windowSize(app, page, 1280, 800);
        await expect(page.locator('.sidebar__tree .sidebar-workspace')).toHaveCount(NAMES.length);
        await waitForPrompt(page);
        await expect(page.locator('.git-badge').first()).toBeVisible();
        // Two collapsed workspaces show their tab count.
        await page.locator('.sidebar-workspace__chevron').nth(3).click();
        await page.locator('.sidebar-workspace__chevron').nth(4).click();
        await shot('1-terminals-empty');

        // Item 1: loose terminals in their own group.
        await page.locator('.sidebar-terminals__new').click();
        await waitForPrompt(page);
        await runInTerminal(page, 'clear; ls -la');
        await page.keyboard.press('Shift+Meta+T');
        await waitForPrompt(page);
        await page.keyboard.press('Shift+Meta+E');
        await expect(page.locator('[data-explorer-terminal]').first()).toBeVisible();
        await shot('1-terminals');

        // Item 2: the sidebar (5 workspaces), compact density, the rail, swapped sides.
        await page.locator('.sidebar__tree .sidebar-workspace__row').nth(1).click();
        await shot('2-sidebar');
        await page.evaluate(() => {
          document.documentElement.dataset['density'] = 'compact';
        });
        await shot('2-sidebar-compact');
        await page.evaluate(() => {
          document.documentElement.dataset['density'] = 'comfortable';
        });

        // Item 3: the default size at the sizes the owner uses.
        await windowSize(app, page, 1440, 900);
        await shot('3-size-1440');
        await windowSize(app, page, 1728, 1117);
        await shot('3-size-1728');
        await windowSize(app, page, 1280, 800);
        await page.keyboard.press('Meta+,');
        await expect(page.locator('.settings')).toBeVisible();
        await page.locator('.settings__section[data-section="appearance"]').click();
        await shot('3-interface-size');
        await page.keyboard.press('Shift+Meta+W');

        // Item 5: Markdown views in place, switched in the file's own pane header.
        await page.locator('.sidebar__tree .sidebar-workspace__row').nth(0).click();
        await page.keyboard.press('Meta+P');
        await page.keyboard.type('README.md');
        await page.keyboard.press('Enter');
        await expect(page.locator('.pane-header .markdown-switch')).toBeVisible();
        await page.keyboard.press('Alt+Meta+V');
        await expect(page.locator('.markdown h1')).toBeVisible();
        await shot('5-markdown-side-by-side');
        await page.keyboard.press('Shift+Meta+V');
        await expect(page.locator('.preview-item__source')).toBeHidden();
        await shot('5-markdown-preview');
      } finally {
        await vt.dispose();
      }
    });
  }
}

test('sidebar with 15 workspaces, rail and minimum window', async () => {
  mkdirSync(out, { recursive: true });
  const home = createHome();
  const folders = Array.from({ length: 15 }, (_, index) =>
    project(
      home,
      `project-${String(index + 1).padStart(2, '0')}-with-a-longer-name`,
      'main',
      index % 3 === 0,
    ),
  );
  const vt = await launchApp({
    home,
    stateFile: stateWith(folders),
    settings: { language: 'cs', 'appearance.colorScheme': 'dark' },
  });
  try {
    const { app, page } = vt;
    await windowSize(app, page, 1280, 800);
    await expect(page.locator('.sidebar__tree .sidebar-workspace')).toHaveCount(15);
    await waitForPrompt(page);
    await settle(page);
    await page.screenshot({ path: join(out, '2-sidebar-15-dark-cs.png') });
    await page.keyboard.press('Meta+B');
    await settle(page);
    await page.screenshot({ path: join(out, '2-rail-dark-cs.png') });
    await page.keyboard.press('Meta+B');
    await windowSize(app, page, 800, 560);
    await settle(page);
    await page.screenshot({ path: join(out, '2-minimum-dark-cs.png') });
  } finally {
    await vt.dispose();
  }
  // Workspaces on the right (swapped sides).
  const second = createHome();
  const swapped = await launchApp({
    home: second,
    stateFile: stateWith(
      NAMES.map(([name, branch, dirty]) => project(second, name, branch, dirty)),
    ),
    settings: { 'appearance.colorScheme': 'dark', 'appearance.workspacesSide': 'right' },
  });
  try {
    const { app, page } = swapped;
    await windowSize(app, page, 1280, 800);
    await waitForPrompt(page);
    await settle(page);
    await page.screenshot({ path: join(out, '2-swapped-dark-en.png') });
  } finally {
    await swapped.dispose();
  }
});
