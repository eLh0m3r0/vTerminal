import { readFileSync, writeFileSync } from 'node:fs';
import { expect, test } from './helpers/test';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../src/daemon/client';
import { launchWithWorkspace, menuCommand, paneCount, waitForPrompt } from './helpers/app';

test('keybindings come from settings.json and drive both shortcuts and the menu', async () => {
  const vt = await launchWithWorkspace({
    settings: { keybindings: { 'pane.splitRight': 'Cmd+E', 'pane.splitDown': null } },
  });
  try {
    const { page, app } = vt;
    await page.keyboard.press('Meta+D');
    await page.keyboard.press('Shift+Meta+D');
    // Keys are handled in order: once the rebound key has split, the unbound ones did nothing.
    await page.keyboard.press('Meta+E');
    await expect.poll(() => paneCount(page)).toBe(2);
    expect(await paneCount(page)).toBe(2);
    const accelerators = await app.evaluate(({ Menu }) => {
      const menu = Menu.getApplicationMenu();
      return [
        menu?.getMenuItemById('pane.splitRight')?.accelerator,
        menu?.getMenuItemById('pane.splitDown')?.accelerator ?? null,
      ];
    });
    expect(accelerators).toEqual(['Command+E', null]);

    // Menu items run renderer commands.
    await waitForPrompt(page, 1);
    await menuCommand(app, 'pane.splitDown');
    await expect.poll(() => paneCount(page)).toBe(3);

    // Rebinding live through the file.
    const file = homeLayout(vt.home).settingsFile;
    const settings = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(
      file,
      JSON.stringify({ ...settings, keybindings: { 'pane.toggleZoom': 'Ctrl+Z' } }),
    );
    await expect
      .poll(() =>
        app.evaluate(
          ({ Menu }) => Menu.getApplicationMenu()?.getMenuItemById('pane.toggleZoom')?.accelerator,
        ),
      )
      .toBe('Control+Z');
    await page.keyboard.press('Control+Z');
    await expect.poll(() => paneCount(page)).toBe(1);
  } finally {
    await vt.dispose();
  }
});

test('the native menu is localised and switches language live', async () => {
  const vt = await launchWithWorkspace({ settings: { language: 'cs' } });
  try {
    const { page, app } = vt;
    const labels = (): Promise<string[]> =>
      app.evaluate(({ Menu }) => Menu.getApplicationMenu()?.items.map((item) => item.label) ?? []);
    expect(await labels()).toEqual([
      'vTerminal',
      'Soubor',
      'Úpravy',
      'Zobrazení',
      'Editor',
      'Podokno',
      'Terminál',
      'Okno',
      'Nápověda',
    ]);
    await expect(page.locator('.sidebar__section-title')).toHaveText('Pracovní prostory');
    await expect(page.locator('html')).toHaveAttribute('lang', 'cs');
    await page.evaluate(() =>
      (
        window as unknown as {
          vterm: { settings: { set: (k: string, v: unknown) => Promise<unknown> } };
        }
      ).vterm.settings.set('language', 'en'),
    );
    await expect
      .poll(labels)
      .toEqual([
        'vTerminal',
        'File',
        'Edit',
        'View',
        'Editor',
        'Pane',
        'Terminal',
        'Window',
        'Help',
      ]);
    await expect(page.locator('.sidebar__section-title')).toHaveText('Workspaces');
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  } finally {
    await vt.dispose();
  }
});

test('"Quit and End All Sessions" ends every session and the daemon', async () => {
  const vt = await launchWithWorkspace();
  const client = await DaemonClient.connect(homeLayout(vt.home).socket);
  const daemonPid = client.daemonPid;
  const sessionPids = (await client.request('list', {})).flatMap((session) =>
    session.pid ? [session.pid] : [],
  );
  client.close();
  expect(sessionPids.length).toBe(1);
  const closed = new Promise<void>((resolve) => vt.app.on('close', () => resolve()));
  await vt.app.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById('app.quitAndEndSessions');
    (item?.click as () => void)();
  });
  await closed;
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  await expect.poll(() => [daemonPid, ...sessionPids].filter(alive)).toEqual([]);
  await vt.dispose();
});

test('app shortcuts and menu commands do not reach the window behind an open dialog', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    const tabs = page.getByRole('tablist', { name: 'Tabs' }).getByRole('tab');
    await expect(tabs).toHaveCount(1);
    // The SSH dialog (modal): ⌘T and ⌘D do nothing behind it, neither as keys nor from the menu.
    await page.keyboard.press('Shift+Meta+O');
    const dialog = page.getByRole('dialog', { name: 'Connect to SSH Host' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Meta+T');
    await page.keyboard.press('Meta+D');
    await menuCommand(app, 'tab.new');
    await expect(tabs).toHaveCount(1);
    expect(await paneCount(page)).toBe(1);
    // Text editing inside the dialog keeps working.
    await dialog.getByRole('combobox').fill('abc');
    await page.keyboard.press('Meta+A');
    await page.keyboard.type('x');
    await expect(dialog.getByRole('combobox')).toHaveValue('x');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    // Quick open is modal too: ⌘W must not close the terminal behind it.
    await page.keyboard.press('Meta+P');
    await expect(page.getByRole('combobox', { name: 'Quick open' })).toBeFocused();
    await page.keyboard.press('Meta+W');
    expect(await paneCount(page)).toBe(1);
    await page.keyboard.press('Escape');
    // Without a dialog the same shortcut works again.
    await page.keyboard.press('Meta+T');
    await expect(tabs).toHaveCount(2);
  } finally {
    await vt.dispose();
  }
});
