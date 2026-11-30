/**
 * docs/screenshots/polish/pane-area-*.png (npm run screenshots): the tab bar and the top of the
 * panes for a lone terminal, a 2×2 split, a pane with three item tabs and a Markdown file alone in
 * its tab — dark and light, Czech. PANE_AREA_SET names the set (before / after).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { createHome, launchApp, repoRoot, waitForPrompt } from './helpers/app';

const out = process.env.POLISH_OUT ?? join(repoRoot, 'docs', 'screenshots', 'polish');
const set = process.env.PANE_AREA_SET ?? 'after';

const terminal = (id: string, cwd: string): object => ({
  id: `i${id}`,
  type: 'terminal',
  props: { sessionId: `s${id}`, cwd },
});
const editor = (id: string, path: string): object => ({
  id: `e${id}`,
  type: 'editor',
  props: { path, preview: false },
});
const pane = (id: string, items: readonly object[]): object => ({
  type: 'pane',
  id: `p${id}`,
  items,
  activeItemId: (items[items.length - 1] as { id: string }).id,
});
const split = (id: string, direction: string, children: readonly object[]): object => ({
  type: 'split',
  id: `s${id}`,
  direction,
  sizes: children.map(() => 1 / children.length),
  children,
});

function state(dir: string): string {
  const readme = join(dir, 'README.md');
  const app = join(dir, 'app.ts');
  const tabs = [
    { id: 'single', layout: pane('a', [terminal('a', dir)]), activePaneId: 'pa' },
    {
      id: 'split',
      layout: split('r', 'row', [
        split('l', 'column', [pane('b', [terminal('b', dir)]), pane('c', [terminal('c', dir)])]),
        split('m', 'column', [pane('d', [editor('d', readme)]), pane('e', [terminal('e', dir)])]),
      ]),
      activePaneId: 'pb',
    },
    {
      id: 'items',
      layout: pane('f', [terminal('f', dir), editor('f1', app), editor('f2', readme)]),
      activePaneId: 'pf',
    },
    { id: 'markdown', layout: pane('g', [editor('g', readme)]), activePaneId: 'pg' },
  ].map((tab) => ({ ...tab, id: `t-${tab.id}` }));
  return JSON.stringify({
    version: 2,
    workspaces: [
      {
        id: 'w0',
        name: 'vterminal',
        color: 'blue',
        kind: 'local',
        root: dir,
        tabs,
        activeTabId: 't-single',
      },
    ],
    activeWorkspaceId: 'w0',
    leftSidebar: { width: 220, collapsed: false },
    rightSidebar: { width: 220, visible: true },
    window: { bounds: null, maximized: false, fullscreen: false },
    terminalZoom: 0,
  });
}

for (const scheme of ['dark', 'light'] as const) {
  test(`pane area (${set}, ${scheme})`, async () => {
    mkdirSync(out, { recursive: true });
    const home = createHome();
    const dir = join(home, 'vterminal');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'README.md'), '# Release dashboard\n\nShips **next** week.\n');
    writeFileSync(join(dir, 'app.ts'), 'export const app = 1;\n');
    const vt = await launchApp({
      home,
      stateFile: state(dir),
      settings: { 'appearance.colorScheme': scheme, language: 'cs' },
    });
    try {
      const { app, page } = vt;
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setContentSize(1280, 800);
      });
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(1280);
      await waitForPrompt(page);
      const shot = async (name: string, focus?: (p: Page) => Promise<void>): Promise<void> => {
        await page.locator(`.tab[data-tab-id="t-${name}"]`).click();
        await focus?.(page);
        await page.waitForTimeout(500);
        await page.mouse.move(640, 700);
        await page.screenshot({
          path: join(out, `pane-area-${name}-${set}-${scheme}-cs.png`),
          clip: { x: 220, y: 0, width: 840, height: 300 },
        });
      };
      await shot('single');
      await shot('split');
      await shot('items');
      await shot('markdown');
    } finally {
      await vt.dispose();
    }
  });
}
