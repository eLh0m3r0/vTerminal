/**
 * Saved commands (SPEC §4.2): created in Settings › Saved Commands (written to settings.json),
 * run from the command palette, the new-tab button's menu (also behind the action bar's Saved
 * Commands button) and their own shortcut — each in a
 * new tab named after the command, in its folder, the command reaching the shell exactly as
 * written; when it ends, the output stays with the usual exit bar.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import {
  answerNextMenu,
  createHome,
  launchWithWorkspace,
  readText,
  runFromPalette,
  terminalText,
} from './helpers/app';
import { addSshWorkspace, expectNoSshProcesses, launchWithSsh } from './helpers/ssh';
import { startSshd } from './helpers/sshd';

/** Output that proves the folder and that nested quotes arrived untouched. */
const QUOTED = `echo "saved:$(pwd)" 'it'"'"'s' && echo "a \\"b\\" c"`;

test('saved commands run from the palette, the + menu and their shortcut in a named new tab', async () => {
  // As written by hand in settings.json: one with a fixed folder and a shortcut, one that types
  // into the active terminal.
  const home = createHome();
  const folder = join(home, 'saved place');
  mkdirSync(folder, { recursive: true });
  const vt = await launchWithWorkspace({
    home,
    settings: {
      savedCommands: [
        { id: 'echo1', name: 'Echo test', command: QUOTED, folder: 'path', path: folder },
        { id: 'typed1', name: 'Typed', command: 'echo typed-$((40+2))', target: 'active' },
      ],
      keybindings: { 'savedCommands.run.echo1': 'Alt+Cmd+J' },
    },
  });
  const { app, page } = vt;
  try {
    // 1. The palette: "Run: Echo test" opens a new tab named after it, in its folder.
    const tabs = page.locator('.tab-bar .tab');
    await expect(tabs).toHaveCount(1);
    await runFromPalette(page, 'Run: Echo test');
    await expect(tabs).toHaveCount(2);
    const active = page.locator('.tab-bar .tab--active .tab__title');
    await expect(active).toHaveText('Echo test');
    await expect.poll(() => terminalText(page)).toContain(`saved:${folder} it's`);
    expect(await terminalText(page)).toContain('a "b" c');
    // The command ended: its output stays, with the exit bar (not closed, not a new prompt).
    await expect(page.locator('.exit-overlay')).toBeVisible();
    await expect(page.locator('.exit-overlay')).toHaveAttribute('data-exit-code', '0');
    await expect(active).toHaveText('Echo test');
    // Restart runs the command again (a fresh run in the same tab).
    await page
      .locator('.exit-overlay')
      .getByRole('button', { name: /Restart/ })
      .click();
    await expect(page.locator('.exit-overlay')).toBeVisible();
    await expect.poll(() => terminalText(page)).toContain(`saved:${folder} it's`);
    await expect(tabs).toHaveCount(2);

    // 2. Its shortcut runs it again, in another new tab.
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    await page.keyboard.press('Alt+Meta+J');
    await expect(tabs).toHaveCount(3);
    await expect(active).toHaveText('Echo test · 2');
    await expect.poll(() => terminalText(page)).toContain(`saved:${folder} it's`);

    // 3. The + button's menu (its chevron) lists the saved commands.
    await page.locator('.tab-bar .tab').first().click();
    await answerNextMenu(app, 'custom:saved-echo1');
    await page.locator('.tab-bar__saved').click();
    await expect(tabs).toHaveCount(4);
    // Equal titles in a workspace are numbered, as for any tab.
    await expect(active).toHaveText('Echo test · 3');
    await expect.poll(() => terminalText(page)).toContain(`saved:${folder} it's`);

    // 4. The action bar's Saved Commands button opens the same menu.
    const barButton = page
      .getByRole('toolbar', { name: 'App actions' })
      .locator('[data-action="savedCommands.menu"]');
    await expect(barButton).toHaveAttribute('aria-label', 'Saved Commands');
    await answerNextMenu(app, 'custom:saved-echo1');
    await barButton.click();
    await expect(tabs).toHaveCount(5);
    await expect(active).toHaveText('Echo test · 4');

    // 5. "Active terminal": typed into the terminal in front, with Return.
    await page.locator('.tab-bar .tab').first().click();
    await expect.poll(() => terminalText(page)).toMatch(/[%$#] *$/m);
    await runFromPalette(page, 'Run: Typed');
    await expect(tabs).toHaveCount(5);
    await expect.poll(() => terminalText(page)).toContain('typed-42');
  } finally {
    await vt.dispose();
  }
});

test('Settings › Saved Commands adds a command (validated) that the palette then runs', async () => {
  const vt = await launchWithWorkspace({});
  const { app, page, home } = vt;
  try {
    // No saved commands yet: the tab bar has no chevron, but the action bar's button is there
    // and its menu offers Save / Manage.
    await expect(page.locator('.tab-bar__saved')).toHaveCount(0);
    await answerNextMenu(app, 'savedCommands.manage');
    await page
      .getByRole('toolbar', { name: 'App actions' })
      .locator('[data-action="savedCommands.menu"]')
      .click();
    const sheet = page.locator('.settings-sheet');
    await expect(sheet.locator('[data-settings-panel="savedCommands"]')).toBeVisible();
    await sheet.getByRole('button', { name: 'Add Command' }).click();
    const editor = sheet.locator('[data-saved-command-editor="new"]');
    // Empty name and command: not saved, and said why.
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(editor.getByText('Enter a name.')).toBeVisible();
    await expect(editor.getByText('Enter a command.')).toBeVisible();
    await editor.locator('input[name="name"]').fill('Where am I');
    await editor.locator('textarea[name="command"]').fill('echo "here:$(pwd)"');
    await editor.getByRole('radio', { name: 'Workspace Folder' }).click();
    await editor.getByRole('button', { name: 'Save' }).click();
    await expect(sheet.locator('.saved-command__name')).toHaveText(['Where am I']);
    await expect
      .poll(() => readText(join(home, 'settings.json')) ?? '')
      .toContain('"command": "echo \\"here:$(pwd)\\""');
    // Run from the list: the sheet closes and the command runs in the workspace folder.
    await sheet.getByRole('button', { name: 'Run “Where am I”' }).click();
    await expect(sheet).toHaveCount(0);
    await expect(page.locator('.tab-bar .tab--active .tab__title')).toHaveText('Where am I');
    await expect.poll(() => terminalText(page)).toContain(`here:${vt.project}`);
    // And the palette offers it.
    await runFromPalette(page, 'Run: Where am I');
    await expect(page.locator('.tab-bar .tab')).toHaveCount(3);
    await expect.poll(() => terminalText(page)).toContain(`here:${vt.project}`);
  } finally {
    await vt.dispose();
  }
});

test('in an SSH workspace a saved command runs on its host, like a new terminal there', async () => {
  const sshd = await startSshd();
  const vt = await launchWithSsh(sshd, {
    settings: {
      savedCommands: [
        {
          id: 'remote1',
          name: 'Remote where',
          command: 'echo "remote:$(pwd):${SSH_CONNECTION:+ssh}"',
          folder: 'workspace',
        },
      ],
    },
  });
  try {
    const { page } = vt;
    await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
    await expect.poll(() => terminalText(page), { timeout: 20_000 }).toMatch(/[%$#] *$/m);
    await runFromPalette(page, 'Run: Remote where');
    await expect(page.locator('.tab-bar .tab')).toHaveCount(2);
    await expect(page.locator('.tab-bar .tab--active .tab__title')).toHaveText('Remote where');
    await expect
      .poll(() => terminalText(page), { timeout: 20_000 })
      .toContain(`remote:${sshd.remoteRoot}:ssh`);
  } finally {
    await vt.dispose();
    await sshd.stop();
    await expectNoSshProcesses(vt.home);
  }
});
