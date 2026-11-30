/**
 * The user-visible flows reworked after UX review 2: pane
 * placement and Settings as a tab (U1), stable tab titles (U2), keyboard paths to the sidebars
 * (U6, B4), sidebar toggles in a narrow window (B7), Edit › Find (U12), context menus (B8),
 * toasts (U5), the empty state (U9), the palette's default view (U11) and the status bar (U8,
 * B9).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import {
  answerNextMenu,
  launchApp,
  launchWithWorkspace,
  menuCommand,
  paneCount,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';
import { editorContent, quickOpen } from './helpers/editor';
import { dragFiles, launchExplorer, row, stageFiles } from './helpers/explorer';

async function windowSize(
  app: ElectronApplication,
  page: Page,
  width: number,
  height: number,
): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height);
    },
    { width, height },
  );
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
}

const paneWidths = (page: Page): Promise<number[]> =>
  page
    .locator('.pane-area .pane')
    .evaluateAll((panes) => panes.map((pane) => Math.round(pane.getBoundingClientRect().width)));

for (const [width, height] of [
  [1280, 800],
  [1440, 900],
] as const) {
  test(`placement at ${width}×${height}: a file clicked in the explorer opens beside the terminal`, async () => {
    const vt = await launchExplorer({ 'notes.txt': 'notes\n' });
    try {
      const { app, page, project } = vt;
      // Both sidebars open (the explorer is: launchExplorer), then with the explorer closed.
      for (const explorer of [true, false]) {
        await windowSize(app, page, width, height);
        if (!explorer) await page.keyboard.press('Alt+Meta+B');
        await expect(page.locator('.app__body > .right-sidebar')).toHaveCount(explorer ? 1 : 0);
        if (explorer) await row(page, join(project, 'notes.txt')).dblclick();
        else await quickOpen(page, 'notes.txt');
        await expect.poll(() => paneCount(page)).toBe(2);
        const [terminal, file] = await paneWidths(page);
        expect(terminal).toBeGreaterThanOrEqual(320);
        expect(file).toBeGreaterThanOrEqual(320);
        await expect(page.locator('.pane').nth(1)).toContainText('notes.txt');
        // Back to a terminal-only tab for the second round.
        await page.locator('.pane').nth(1).locator('.pane-header').click();
        await page.keyboard.press('Meta+W');
        await expect.poll(() => paneCount(page)).toBe(1);
        if (!explorer) await page.keyboard.press('Alt+Meta+B');
      }
    } finally {
      await vt.dispose();
    }
  });
}

test('placement: items stack in the editor pane; no room stacks with a hint; Settings is a tab', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page, project } = vt;
    for (const name of ['a.ts', 'b.ts', 'c.ts', 'README.md'])
      writeFileSync(join(project, name), `// ${name}\n`);
    await windowSize(app, page, 1320, 840);
    // The first file opens beside the terminal…
    await quickOpen(page, 'a.ts');
    await expect.poll(() => paneCount(page)).toBe(2);
    // …the next one stacks in that editor pane (no third column).
    await quickOpen(page, 'b.ts');
    await expect.poll(() => paneCount(page)).toBe(2);
    await expect(page.locator('.pane').nth(1).locator('.pane-tab')).toHaveCount(2);
    // The tab keeps the terminal's name whatever item has the focus.
    await expect(page.locator('.tab .tab__title')).toHaveText('project');
    // ⇧⌘V shows the Markdown preview in place: the same item, no extra pane (owner item 5).
    await quickOpen(page, 'README.md');
    await page.keyboard.press('Shift+Meta+V');
    await expect(page.locator('.markdown')).toBeVisible();
    await expect.poll(() => paneCount(page)).toBe(2);

    // Settings are an app-level sheet, not a tab of the workspace: the tabs stay as they were.
    await page.keyboard.press('Meta+,');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
    await expect(page.locator('.tab')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Settings' })).toHaveCount(0);

    // No room for two halves of the minimum width: the file stacks onto the terminal and a hint
    // offers to open it to the side anyway, which splits.
    await page.evaluate(() =>
      (
        window as unknown as {
          vterm: { settings: { set: (k: string, v: unknown) => Promise<unknown> } };
        }
      ).vterm.settings.set('workbench.minSplitWidth', 800),
    );
    await page.keyboard.press('Meta+T');
    await waitForPrompt(page);
    await quickOpen(page, 'c.ts');
    await expect.poll(() => paneCount(page)).toBe(1);
    await expect(page.locator('.pane-tab')).toHaveCount(2);
    const hint = page.locator('.toast', { hasText: 'no room to open this beside the terminal' });
    await expect(hint).toContainText('800 px');
    await hint.getByRole('button', { name: 'Open to the Side' }).click();
    await expect.poll(() => paneCount(page)).toBe(2);
    await expect(page.locator('.pane').nth(1)).toContainText('c.ts');
    // ⌥-click / ⌘↵ always split, whatever the width: the pane area scrolls if it must.
    await quickOpen(page, 'a.ts', { toSide: true });
    await expect.poll(() => paneCount(page)).toBe(3);
  } finally {
    await vt.dispose();
  }
});

test('dividers stop at the pane minimum; a small window scrolls the panes instead', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page } = vt;
    await windowSize(app, page, 1320, 840);
    await page.keyboard.press('Meta+D');
    await waitForPrompt(page, 1);
    const divider = page.locator('.divider--row');
    const box = await divider.boundingBox();
    if (!box) throw new Error('no divider');
    await page.mouse.move(box.x + 1, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 2000, box.y + 200, { steps: 8 });
    await page.mouse.up();
    const [, right] = await paneWidths(page);
    expect(right).toBeGreaterThanOrEqual(279);
    expect(right).toBeLessThanOrEqual(282);
    // Three panes in the minimum window: each keeps 280 px, the pane area scrolls sideways.
    // A 280 px pane has no room for a split: ⌘D says so and "Split Anyway" does it (QA Q3).
    await page.keyboard.press('Meta+D');
    await page.locator('.toast').getByRole('button', { name: 'Split Anyway' }).click();
    await waitForPrompt(page, 2);
    await windowSize(app, page, 720, 420);
    for (const width of await paneWidths(page)) expect(width).toBeGreaterThanOrEqual(279);
    const scroll = await page
      .locator('.pane-area__scroller')
      .evaluate((area) => area.scrollWidth > area.clientWidth);
    expect(scroll).toBe(true);
  } finally {
    await vt.dispose();
  }
});

test('keyboard: ⌃0 to the workspaces tree, arrows, Enter opens a tab, Escape back; ⇧⌘E focuses the explorer', async () => {
  const vt = await launchExplorer({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
  try {
    const { page } = vt;
    await page.keyboard.press('Meta+T');
    await waitForPrompt(page);
    await page.keyboard.press('Control+0');
    const selectedRow = page.locator('.sidebar-tab--selected');
    await expect(selectedRow).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.sidebar-tab').nth(0)).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.sidebar-workspace__row')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(page.locator('.tab').nth(0)).toHaveClass(/tab--active/);
    // Enter handed the keyboard to the tab's terminal.
    await expect(page.locator('[data-terminal] .xterm-helper-textarea').first()).toBeFocused();
    await page.keyboard.type('echo typed-after-enter');
    await page.keyboard.press('Enter');
    await expect.poll(() => terminalText(page)).toContain('\ntyped-after-enter');

    // Escape from the tree returns to the active pane. (The tree takes the keyboard a moment
    // after ⌃0: an Escape sent before that would go to the terminal instead.)
    await page.keyboard.press('Control+0');
    await expect(selectedRow).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-terminal] .xterm-helper-textarea').first()).toBeFocused();

    // ⇧⌘E with the explorer hidden: it shows, takes the keyboard and selects the first row.
    await page.keyboard.press('Alt+Meta+B');
    await expect(page.locator('.right-sidebar')).toHaveCount(0);
    await page.keyboard.press('Shift+Meta+E');
    await expect(page.locator('.explorer-tree')).toBeFocused();
    await expect(page.locator('.explorer-row[aria-selected="true"]')).toHaveCount(1);
    await page.keyboard.press('ArrowDown');
    await expect(row(page, join(vt.project, 'b.txt'))).toHaveAttribute('aria-selected', 'true');
    // The arrows went to the tree, not to the shell.
    expect(await terminalText(page)).not.toContain('[B');
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-terminal] .xterm-helper-textarea').first()).toBeFocused();
  } finally {
    await vt.dispose();
  }
});

test('keyboard regions follow the active workspace (explorer state is per workspace)', async () => {
  const vt = await launchExplorer({ 'a.txt': 'a\n', 'b.txt': 'b\n' });
  try {
    const { app, page, home, project } = vt;
    const second = join(home, 'second');
    mkdirSync(second);
    writeFileSync(join(second, 'x.txt'), 'x\n');
    writeFileSync(join(second, 'y.txt'), 'y\n');
    await app.evaluate(({ BrowserWindow }, folder) => {
      BrowserWindow.getAllWindows()[0]?.webContents.send('vterm:workspaces:openFolder', folder);
    }, second);
    await expect(page.locator('.sidebar-workspace__name')).toHaveText(['project', 'second']);
    await waitForPrompt(page);
    // ⇧⌘E in the second workspace: its own tree, its first row.
    await page.keyboard.press('Shift+Meta+E');
    await expect(page.locator('.explorer-tree')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(row(page, join(second, 'y.txt'))).toHaveAttribute('aria-selected', 'true');
    // ⌃0: the sidebar row of the second workspace's tab; ↑ reaches its workspace row.
    await page.keyboard.press('Control+0');
    await expect(page.locator('.sidebar-tab--selected')).toBeFocused();
    // Back to the first workspace with ⌃1: its explorer keeps its own selection.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+1');
    await page.keyboard.press('Shift+Meta+E');
    await expect(page.locator('.explorer-tree')).toBeFocused();
    await expect(row(page, join(project, 'a.txt'))).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.explorer-row[aria-selected="true"]')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-terminal] .xterm-helper-textarea').first()).toBeFocused();
  } finally {
    await vt.dispose();
  }
});

test('minimum window: explicit sidebar toggles open overlays above the panes', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page } = vt;
    await windowSize(app, page, 720, 420);
    await expect(page.locator('.sidebar--rail')).toBeVisible();
    await page.keyboard.press('Meta+B');
    const left = page.locator('[data-sidebar-overlay="left"]');
    await expect(left).toBeVisible();
    await expect(left.locator('.sidebar-workspace__row')).toBeVisible();
    await page.keyboard.press('Meta+B');
    await expect(left).toHaveCount(0);
    await page.keyboard.press('Alt+Meta+B');
    const right = page.locator('[data-sidebar-overlay="right"]');
    await expect(right.locator('.right-sidebar')).toBeVisible();
    // A click into the panes closes it.
    await page.locator('.pane').first().click();
    await expect(right).toHaveCount(0);
    // Growing the window turns an open overlay into the regular sidebar.
    await page.keyboard.press('Alt+Meta+B');
    await expect(right).toBeVisible();
    await windowSize(app, page, 1400, 840);
    await expect(right).toHaveCount(0);
    await expect(page.locator('.app__body > .right-sidebar')).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('Edit › Find reaches the terminal find bar and the editor search; context menus act', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page, project } = vt;
    await runInTerminal(page, 'echo find-me-please');
    await menuCommand(app, 'edit.find');
    await expect(page.locator('.find-bar')).toBeVisible();
    await page.keyboard.press('Escape');

    writeFileSync(join(project, 'notes.ts'), 'const findable = 1;\n');
    await quickOpen(page, 'notes.ts');
    await editorContent(page).click();
    await page.keyboard.press('Meta+F');
    await expect(page.locator('.cm-search')).toBeVisible();
    await page.keyboard.press('Escape');
    await menuCommand(app, 'edit.replace');
    await expect(page.locator('.cm-search input[name="replace"]')).toBeFocused();

    // Item tab menu: Move to New Tab.
    await quickOpen(page, 'notes.ts', { toSide: true });
    await expect.poll(() => paneCount(page)).toBe(3);
    await answerNextMenu(app, 'item.moveToNewTab');
    await page.locator('.pane').nth(2).locator('.pane-header').click({ button: 'right' });
    await expect(page.locator('.tab')).toHaveCount(2);
    await expect.poll(() => paneCount(page)).toBe(1);

    // Tab menu: Close Other Tabs.
    await answerNextMenu(app, 'tab.closeOthers');
    await page.locator('.tab').nth(1).click({ button: 'right' });
    await expect(page.locator('.tab')).toHaveCount(1);

    // Terminal menu: Select All, then Copy puts the screen on the clipboard.
    await page.keyboard.press('Meta+T');
    await waitForPrompt(page);
    await runInTerminal(page, 'echo menu-copy-check');
    await answerNextMenu(app, 'terminal.selectAll');
    await page.locator('[data-terminal]').first().click({ button: 'right' });
    // The menu chunk loads on the first right-click: wait for the selection before answering
    // the next menu.
    await expect(page.locator('[data-terminal] .xterm-selection div').first()).toBeVisible();
    await answerNextMenu(app, 'terminal.copy');
    await page.locator('[data-terminal]').first().click({ button: 'right' });
    await expect
      .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toContain('menu-copy-check');
  } finally {
    await vt.dispose();
  }
});

test('toasts: at most two, same kind coalesces, each keeps its own Undo', async () => {
  const vt = await launchExplorer({ 'one.txt': '1\n', 'two.txt': '2\n', 'three.txt': '3\n' });
  try {
    const { app, page, project } = vt;
    await quickOpen(page, 'one.txt');
    await menuCommand(app, 'editor.copyPath');
    await menuCommand(app, 'editor.copyPath');
    await expect(page.locator('.toast')).toHaveCount(1);
    await expect(page.locator('.toast__count')).toHaveText('×2');
    // Two moves to the Trash: each toast offers the Undo of its own move (round 3, N21).
    for (const name of ['two.txt', 'three.txt']) {
      await row(page, join(project, name)).click();
      await page.keyboard.press('Meta+Backspace');
      await expect(row(page, join(project, name))).toHaveCount(0);
    }
    await expect(page.locator('.toast')).toHaveCount(2);
    await expect(page.locator('.toast__action')).toHaveCount(2);
    // The older toast's Undo brings back its file (not the newer one's).
    await page.locator('.toast').first().locator('.toast__action').click();
    await expect(row(page, join(project, 'two.txt'))).toHaveCount(1);
    await expect(row(page, join(project, 'three.txt'))).toHaveCount(0);
    await expect(page.locator('.toast__action')).toHaveCount(1);
    // Toasts never cover the explorer: they sit inside the pane area.
    const toast = await page.locator('.toasts').boundingBox();
    const explorer = await page.locator('.right-sidebar').boundingBox();
    if (!toast || !explorer) throw new Error('not visible');
    expect(toast.x + toast.width).toBeLessThanOrEqual(explorer.x);
  } finally {
    await vt.dispose();
  }
});

test('empty state: equal actions with shortcuts, a folder drop target', async () => {
  const vt = await launchApp();
  try {
    const { page, home } = vt;
    // A terminal right away (owner feedback 1), a folder, an SSH host.
    const actions = page.locator('.empty-state__action');
    await expect(actions).toHaveCount(3);
    await expect(actions.nth(0)).toContainText('⇧⌘T');
    await expect(actions.nth(1)).toContainText('⌘O');
    await expect(actions.nth(2)).toContainText('⇧⌘O');
    const [first, a, b] = await actions.evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect()),
    );
    // The first across, the other two side by side and equal.
    expect(Math.round(first?.width ?? 0)).toBeGreaterThan(Math.round(a?.width ?? 0));
    expect(Math.round(a?.width ?? 0)).toBe(Math.round(b?.width ?? 1));
    expect(Math.round(a?.y ?? 0)).toBe(Math.round(b?.y ?? 1));
    await expect(page.locator('.empty-state__hint')).toContainText('drag a folder');
    // Dragging something from Finder over it shows where it goes.
    await stageFiles(page, [join(home, 'settings.json')]);
    await dragFiles(page, page.locator('.pane-area--empty'), { drop: false });
    await expect(page.locator('.pane-area__drop')).toContainText('Open as workspace');
  } finally {
    await vt.dispose();
  }
});

test('palette: recent first, nothing destructive by default; the status bar names the process', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    await page.keyboard.press('Shift+Meta+P');
    const options = page.locator('.palette__option');
    await expect(options.first()).toBeVisible();
    const labels = await options.allTextContents();
    expect(labels.join('|')).not.toMatch(/Quit|Close Workspace|Close Other/);
    await page.keyboard.type('split right');
    await page.keyboard.press('Enter');
    await expect.poll(() => paneCount(page)).toBe(2);
    await page.keyboard.press('Shift+Meta+P');
    await expect(page.locator('.palette__group').first()).toHaveText('Recently used');
    await expect(options.first()).toContainText('Split Right');
    await page.keyboard.type('quit');
    await expect(options.filter({ hasText: 'Quit and End All Sessions' })).toHaveCount(1);
    await page.keyboard.press('Escape');

    // The status bar names the terminal's process (with its state) instead of "Running".
    await runInTerminal(page, 'sleep 30');
    await expect(page.locator('.status-bar__process')).toContainText('sleep');
    await expect(page.locator('.status-bar__process')).toHaveAttribute('title', 'sleep is running');
    await page.keyboard.press('Control+C');
  } finally {
    await vt.dispose();
  }
});
