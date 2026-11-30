/**
 * Generates docs/screenshots/redesign/<set>/frame-*.png and sidebar-compact-*.png (npm run
 * screenshots): the workbench with 5 workspaces and a 2×2 split of framed panes, and the
 * workspaces sidebar next to it — dark and light, Czech. FRAME_EXTRAS=1 adds the edge cases
 * (15 workspaces, branch setting, rail, zoom, narrow, Large size) for a look at them.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { createHome, launchApp, repoRoot, waitForPrompt } from './helpers/app';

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
  ['vterminal', 'main', true, 4],
  ['customer-portal-frontend-redesign-2026', 'feature/very-long-branch-name', false, 3],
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
  ['dark', 'cs'],
  ['light', 'cs'],
] as const;

for (const [scheme, language] of RUNS) {
  const tag = `${scheme}-${language}`;
  test(`frame and compact sidebar (${tag})`, async () => {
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
      const shot = async (
        name: string,
        clip?: { x: number; y: number; width: number; height: number },
      ): Promise<void> => {
        await settle(page);
        await page.screenshot({ path: join(out, `${name}-${tag}.png`), ...(clip ? { clip } : {}) });
      };
      await windowSize(app, page, 1280, 800);
      await waitForPrompt(page);
      await expect(page.locator('.cm-content').first()).toContainText('Release dashboard');
      await shot('frame');
      await shot('sidebar-compact', { x: 0, y: 0, width: 300, height: 800 });
      if (!process.env.FRAME_EXTRAS) return;

      await page.locator('.pane').first().click();
      await shot('x-focus');
      await page.keyboard.press('Meta+Shift+Enter');
      await shot('x-zoom');
      await page.keyboard.press('Meta+Shift+Enter');
      await windowSize(app, page, 760, 560);
      await shot('x-narrow');
      await windowSize(app, page, 1280, 800);
      await page.evaluate(() =>
        (
          window as unknown as {
            vterm: { settings: { set: (k: string, v: unknown) => Promise<unknown> } };
          }
        ).vterm.settings.set('appearance.workspaceBranch', true),
      );
      await shot('x-branch', { x: 0, y: 0, width: 300, height: 800 });
      await page.evaluate(() =>
        (
          window as unknown as {
            vterm: { settings: { set: (k: string, v: unknown) => Promise<unknown> } };
          }
        ).vterm.settings.set('appearance.density', 'compact'),
      );
      await shot('x-compact', { x: 0, y: 0, width: 300, height: 800 });
      await shot('x-compact-full');
    } finally {
      await vt.dispose();
    }
  });
}
