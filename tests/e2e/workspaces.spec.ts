import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication } from '@playwright/test';
import { expect, test } from './helpers/test';
import {
  answerDialogs,
  answerNextMenu,
  dialogCalls,
  launchWithWorkspace,
  runInTerminal,
  waitForPrompt,
} from './helpers/app';

/** Opens a folder the way a Dock drop / `open -a` does (main → renderer openFolder event). */
async function openFolder(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, folder) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('vterm:workspaces:openFolder', folder);
  }, path);
}

test('tabs: new, rename, reorder, switch with ⌘digits, close', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    const titles = page.locator('.tab .tab__title');
    await page.keyboard.press('Meta+T');
    await page.keyboard.press('Meta+T');
    await expect(page.locator('.tab')).toHaveCount(3);
    await expect(page.locator('.sidebar-tab')).toHaveCount(3);

    await page.locator('.tab').nth(0).dblclick();
    await page.keyboard.type('alpha');
    await page.keyboard.press('Enter');
    await expect(titles.nth(0)).toHaveText('alpha');
    await page.locator('.sidebar-tab').nth(1).dblclick();
    await page.keyboard.type('beta');
    await page.keyboard.press('Enter');
    await expect(titles.nth(1)).toHaveText('beta');

    // Drag "alpha" behind "beta".
    const beta = await page.locator('.tab').nth(1).boundingBox();
    if (!beta) throw new Error('tab not visible');
    await page
      .locator('.tab')
      .nth(0)
      .dragTo(page.locator('.tab').nth(1), {
        targetPosition: { x: beta.width - 5, y: beta.height / 2 },
      });
    await expect(titles.nth(0)).toHaveText('beta');
    await expect(titles.nth(1)).toHaveText('alpha');

    await page.keyboard.press('Meta+1');
    await expect(page.locator('.tab--active .tab__title')).toHaveText('beta');
    await page.keyboard.press('Shift+Meta+]');
    await expect(page.locator('.tab--active .tab__title')).toHaveText('alpha');

    await page.locator('.tab--active').hover();
    await page.locator('.tab--active').getByRole('button', { name: 'Close tab' }).click();
    await expect(page.locator('.tab')).toHaveCount(2);
    await page.keyboard.press('Shift+Meta+W');
    await expect(page.locator('.tab')).toHaveCount(1);
  } finally {
    await vt.dispose();
  }
});

test('workspaces: add, rename, recolour, reorder, move a tab across, select with ⌃digits, close', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    const second = join(vt.home, 'second');
    mkdirSync(second);
    await openFolder(app, second);
    const names = page.locator('.sidebar-workspace__name');
    await expect(names).toHaveText(['project', 'second']);
    await waitForPrompt(page);

    // Opening the same folder again focuses the existing workspace.
    await page.keyboard.press('Control+1');
    await openFolder(app, second);
    await expect(names).toHaveCount(2);
    await expect(
      page.locator('.sidebar-workspace__row--active .sidebar-workspace__name'),
    ).toHaveText('second');

    await page.locator('.sidebar-workspace__row').nth(1).dblclick();
    await page.keyboard.press('Meta+A');
    await page.keyboard.type('Renamed');
    await page.keyboard.press('Enter');
    await expect(names.nth(1)).toHaveText('Renamed');

    await answerNextMenu(app, 'color:green');
    await page.locator('.sidebar-workspace__row').nth(1).click({ button: 'right' });
    await expect(page.locator('.sidebar-workspace__row').nth(1)).toHaveAttribute(
      'style',
      /workspace-green/,
    );

    // Reorder: drop "Renamed" above "project".
    await page
      .locator('.sidebar-workspace__row')
      .nth(1)
      .dragTo(page.locator('.sidebar-workspace__row').nth(0), { targetPosition: { x: 40, y: 3 } });
    await expect(names).toHaveText(['Renamed', 'project']);

    // Move the tab of "project" into "Renamed".
    await page.keyboard.press('Control+2');
    await expect(
      page.locator('.sidebar-workspace__row--active .sidebar-workspace__name'),
    ).toHaveText('project');
    const tabRow = page.locator('.sidebar-workspace').nth(1).locator('.sidebar-tab').first();
    await tabRow.dragTo(page.locator('.sidebar-workspace__row').nth(0));
    await expect(page.locator('.sidebar-workspace').nth(0).locator('.sidebar-tab')).toHaveCount(2);
    await expect(page.locator('.sidebar-workspace').nth(1).locator('.sidebar-tab')).toHaveCount(0);

    // Close the workspace with running sessions: confirmation first.
    await answerDialogs(app, 0);
    await answerNextMenu(app, 'close');
    await page.locator('.sidebar-workspace__row').nth(0).click({ button: 'right' });
    await expect(names).toHaveText(['project']);
    expect((await dialogCalls(app))[0]?.message).toBe('Close workspace “Renamed”?');
  } finally {
    await vt.dispose();
  }
});

test('sidebar collapses to a rail, resizes, and background output marks a tab unread', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    await runInTerminal(page, 'sleep 1; echo background-done');
    await page.keyboard.press('Meta+T');
    await waitForPrompt(page);
    await expect(page.locator('.tab').nth(0).locator('.tab__status--unread')).toBeVisible({
      timeout: 5000,
    });
    await page.keyboard.press('Meta+1');
    await expect(page.locator('.tab__status--unread')).toHaveCount(0);

    const sidebar = page.locator('.sidebar--left');
    const width = (await sidebar.boundingBox())?.width ?? 0;
    const resizer = page.locator('.sidebar-resizer--left');
    const box = await resizer.boundingBox();
    if (!box) throw new Error('resizer not visible');
    await page.mouse.move(box.x + 3, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 63, box.y + 200, { steps: 4 });
    await page.mouse.up();
    await expect
      .poll(async () => Math.round((await sidebar.boundingBox())?.width ?? 0))
      .toBe(Math.round(width + 60));

    await page.keyboard.press('Meta+B');
    await expect(page.locator('.sidebar--rail')).toBeVisible();
    await expect(page.locator('.rail__workspace')).toHaveText(['P']);
    await page.keyboard.press('Meta+B');
    await expect(page.locator('.sidebar--left')).toBeVisible();
  } finally {
    await vt.dispose();
  }
});
