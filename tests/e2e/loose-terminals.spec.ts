/**
 * Loose terminals (owner feedback 1): File › New Terminal opens a shell at once without a
 * workspace, in its own "Terminals" group below the workspaces; the explorer offers to open the
 * shell's folder as a workspace, which moves the tab there. (QA Q5 is in persistence.spec.ts.)
 */
import { mkdirSync } from 'node:fs';
import type { Locator } from '@playwright/test';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { createHome, launchApp, runInTerminal, terminalText, waitForPrompt } from './helpers/app';

type Box = { x: number; y: number; width: number; height: number };

test('New Terminal opens a loose terminal; Open This Folder as a Workspace adopts it', async () => {
  // A custom start folder (Settings › Terminal), so the test never starts shells in the real home.
  const home = createHome();
  const start = join(home, 'start');
  mkdirSync(start, { recursive: true });
  const vt = await launchApp({
    home,
    settings: { 'terminal.newTerminalFolder': 'custom', 'terminal.newTerminalCustomFolder': start },
  });
  try {
    const { page } = vt;
    // Empty app: the sidebar offers New Terminal, and so does the empty state.
    const sidebarNew = page.locator('.sidebar-terminals__new');
    await expect(sidebarNew).toBeVisible();
    await expect(page.locator('.empty-state__action').first()).toContainText('New Terminal');
    await sidebarNew.click();
    await waitForPrompt(page);
    const group = page.locator('[data-terminals]');
    await expect(group).toBeVisible();
    await expect(group.locator('.sidebar-tab')).toHaveCount(1);
    // Not a project workspace: nothing in the workspace tree.
    await expect(page.locator('.sidebar__tree .sidebar-workspace')).toHaveCount(0);
    await runInTerminal(page, 'pwd');
    await expect.poll(() => terminalText(page)).toContain(start);

    // ⇧⌘T adds a second loose terminal (the same group).
    await page.keyboard.press('Shift+Meta+T');
    await expect(group.locator('.sidebar-tab')).toHaveCount(2);
    await waitForPrompt(page);

    // The explorer has no folder for it, only the offer; adopting moves the tab.
    const folder = join(home, 'adopted');
    mkdirSync(folder, { recursive: true });
    await runInTerminal(page, `cd ${folder}`);
    await page.keyboard.press('Shift+Meta+E');
    const note = page.locator('[data-explorer-loose]');
    await expect(note).toBeVisible();
    await expect(note).toContainText('adopted', { timeout: 10_000 });
    // The note fits the sidebar: the button and the path stay inside its box.
    const boxOf = async (target: Locator): Promise<Box> => {
      const found = await target.boundingBox();
      if (!found) throw new Error('element has no box');
      return found;
    };
    const sidebarBox = await boxOf(note.locator('xpath=..'));
    const noteBox = await boxOf(note);
    for (const el of [note, note.getByRole('button'), note.locator('.explorer-empty__path')]) {
      const b = await boxOf(el);
      expect(b.x).toBeGreaterThanOrEqual(noteBox.x - 0.5);
      expect(b.x + b.width).toBeLessThanOrEqual(noteBox.x + noteBox.width + 0.5);
    }
    expect(noteBox.x + noteBox.width).toBeLessThanOrEqual(sidebarBox.x + sidebarBox.width + 0.5);
    const viewportWidth = await page.evaluate(() => window.innerWidth);
    const buttonBox = await boxOf(note.getByRole('button'));
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(viewportWidth - 4);
    await note.getByRole('button').click();
    await expect(page.locator('.sidebar__tree .sidebar-workspace')).toHaveCount(1);
    await expect(page.locator('.sidebar-workspace--active .sidebar-workspace__name')).toHaveText(
      'adopted',
    );
    await expect(group.locator('.sidebar-tab')).toHaveCount(1);
    // The same shell, now in the workspace (its history is still there).
    await expect.poll(() => terminalText(page)).toContain(`cd ${folder}`);
    await expect(page.locator('.explorer-tree, [data-explorer-loose]').first()).toBeVisible();
    await expect(page.locator('[data-explorer-loose]')).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});
