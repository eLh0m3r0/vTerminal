/**
 * Loose terminals (owner feedback 1): File › New Terminal opens a shell at once without a
 * workspace, in its own "Terminals" group below the workspaces; the explorer shows the shell's
 * folder and offers to open it as a workspace, which moves the tab there. (QA Q5 is in
 * persistence.spec.ts.)
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import type { Locator } from '@playwright/test';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import {
  createHome,
  launchApp,
  launchWithWorkspace,
  menuCommand,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';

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

    // The explorer shows the shell's folder (owner feedback 2026-12-05) and offers to adopt it.
    const folder = join(home, 'adopted');
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'inside.txt'), 'x');
    await runInTerminal(page, `cd ${folder}`);
    await page.keyboard.press('Shift+Meta+E');
    const note = page.locator('[data-explorer-terminal="ok"]');
    await expect(note).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('.explorer-root__name')).toHaveText('adopted');
    await expect(page.locator('.explorer-tree')).toContainText('inside.txt');
    // The offer fits the sidebar.
    const boxOf = async (target: Locator): Promise<Box> => {
      const found = await target.boundingBox();
      if (!found) throw new Error('element has no box');
      return found;
    };
    const sidebarBox = await boxOf(page.locator('[data-explorer]'));
    const buttonBox = await boxOf(note.getByRole('button'));
    expect(buttonBox.x).toBeGreaterThanOrEqual(sidebarBox.x - 0.5);
    expect(buttonBox.x + buttonBox.width).toBeLessThanOrEqual(
      sidebarBox.x + sidebarBox.width + 0.5,
    );
    await note.getByRole('button').click();
    await expect(page.locator('.sidebar__tree .sidebar-workspace')).toHaveCount(1);
    await expect(page.locator('.sidebar-workspace--active .sidebar-workspace__name')).toHaveText(
      'adopted',
    );
    await expect(group.locator('.sidebar-tab')).toHaveCount(1);
    // The same shell, now in the workspace (its history is still there).
    await expect.poll(() => terminalText(page)).toContain(`cd ${folder}`);
    await expect(page.locator('.explorer-tree')).toBeVisible();
    await expect(page.locator('[data-explorer-terminal]')).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('Reveal Terminal Folder in Explorer roots a loose terminal’s explorer at its folder and follows it', async () => {
  const home = createHome();
  const start = join(home, 'start');
  const project = join(start, 'project');
  const other = join(home, 'other');
  for (const folder of [join(project, 'src'), other]) mkdirSync(folder, { recursive: true });
  writeFileSync(join(other, 'other.txt'), 'o');
  const vt = await launchApp({
    home,
    settings: { 'terminal.newTerminalFolder': 'custom', 'terminal.newTerminalCustomFolder': start },
  });
  try {
    const { app, page } = vt;
    await page.locator('.sidebar-terminals__new').click();
    await waitForPrompt(page);
    await runInTerminal(page, `cd ${project}`);
    await expect.poll(() => terminalText(page)).toContain(`cd ${project}`);
    // The command opens the explorer at the terminal's folder.
    await menuCommand(app, 'explorer.revealCwd');
    const rootName = page.locator('.explorer-root__name');
    await expect(rootName).toHaveText('project', { timeout: 10_000 });
    const tree = page.locator('.explorer-tree');
    await expect(tree).toContainText('src');
    // Deeper inside, the tree stays and the folder is revealed and selected (no re-rooting).
    await runInTerminal(page, 'cd src');
    const srcRow = tree.locator(`[data-path="${join(project, 'src')}"]`);
    // (Asked until the shell's new folder has reached the app.)
    await expect
      .poll(async () => {
        await menuCommand(app, 'explorer.revealCwd');
        return srcRow.getAttribute('aria-selected');
      })
      .toBe('true');
    await expect(rootName).toHaveText('project');
    // Outside it, the explorer follows the shell to the new folder.
    await runInTerminal(page, `cd ${other}`);
    await expect(rootName).toHaveText('other', { timeout: 10_000 });
    await expect(tree).toContainText('other.txt');
    // The disk (an over-broad folder) is shown only on the user's request.
    await runInTerminal(page, 'cd /');
    const broad = page.locator('[data-explorer-terminal="broad"]');
    await expect(broad).toBeVisible({ timeout: 10_000 });
    await expect(broad).toContainText('top of the disk');
    await expect(broad.getByRole('button', { name: 'Show Its Files' })).toBeVisible();
    await expect(tree).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('Reveal Terminal Folder in Explorer says so when the shell is outside the workspace', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page, project } = vt;
    const outside = join(project, '..', 'elsewhere');
    mkdirSync(outside, { recursive: true });
    await runInTerminal(page, `cd ${outside}`);
    await expect.poll(() => terminalText(page)).toContain('elsewhere');
    await menuCommand(app, 'explorer.revealCwd');
    const toast = page.locator('.toast', { hasText: 'outside the workspace' });
    await expect(toast).toBeVisible({ timeout: 10_000 });
    await expect(toast.getByRole('button', { name: 'Open as Workspace' })).toBeVisible();
    await expect(page.locator('.explorer-root__name')).toHaveText('project');
  } finally {
    await vt.dispose();
  }
});
