/**
 * E2E helpers for SSH workspaces: launch the app against a throw-away sshd (VTERM_SSH_CONFIG,
 * never ~/.ssh), add a workspace through the real dialog, and verify that no ssh process
 * outlives the test.
 */
import { type ElectronApplication, expect, type Page } from '@playwright/test';
import { launchApp, type LaunchOptions, type VtApp } from './app';
import { sshProcessesMentioning, type TestSshd } from './sshd';

export async function launchWithSsh(sshd: TestSshd, options: LaunchOptions = {}): Promise<VtApp> {
  return launchApp({
    ...options,
    env: { VTERM_SSH_CONFIG: sshd.config, ...options.env },
  });
}

/** The dialog flow: choose a host (typed filter + ↩), then a remote folder, then Add. */
export async function addSshWorkspace(page: Page, alias: string, folder: string): Promise<void> {
  await page.keyboard.press('Shift+Meta+O');
  const dialog = page.getByRole('dialog', { name: 'Connect to SSH Host' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('combobox').fill(alias);
  await dialog.getByRole('combobox').press('Enter');
  await expect(dialog.getByRole('status')).toHaveText(`Connected to ${alias}`);
  const field = dialog.getByLabel('Remote folder');
  await field.fill(folder);
  await expect(dialog.getByText('Folder found')).toBeVisible();
  await dialog.getByRole('button', { name: 'Add Workspace' }).click();
  await expect(dialog).toBeHidden();
}

/** Id of the workspace shown in the sidebar under `name`. */
export async function workspaceId(page: Page, name: string): Promise<string> {
  const row = page.locator('.sidebar-workspace__row', { hasText: name }).first();
  const id = await row.getAttribute('data-workspace-id');
  if (!id) throw new Error(`no workspace ${name}`);
  return id;
}

/** Waits until no ssh client process mentions `needle` (masters and mux clients ended). */
export async function expectNoSshProcesses(needle: string): Promise<void> {
  await expect.poll(() => sshProcessesMentioning(needle), { timeout: 10_000 }).toEqual([]);
}

/** Records the ids of the next native context menu and answers it with `answer` (or nothing). */
export async function captureNextMenu(
  app: ElectronApplication,
  answer: string | null,
): Promise<void> {
  await app.evaluate(({ Menu }, id) => {
    const proto = Menu.prototype as unknown as {
      popup: (options?: { callback?: () => void }) => void;
    };
    proto.popup = function popup(this: Electron.Menu, options?: { callback?: () => void }): void {
      const ids: string[] = [];
      const walk = (items: Electron.MenuItem[]): void => {
        for (const item of items) {
          if (item.id) ids.push(item.id);
          if (item.type === 'submenu' && item.submenu) walk(item.submenu.items);
        }
      };
      walk(this.items);
      (globalThis as { __vtMenuIds?: string[] }).__vtMenuIds = ids;
      if (id !== null) this.getMenuItemById(id)?.click();
      options?.callback?.();
    };
  }, answer);
}

export async function lastMenuIds(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => (globalThis as { __vtMenuIds?: string[] }).__vtMenuIds ?? []);
}
