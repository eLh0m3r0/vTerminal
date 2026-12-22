/**
 * SSH workspaces end to end, against a throw-away user-level sshd on localhost (its own keys,
 * config and known_hosts in a temp dir; VTERM_SSH_CONFIG, never ~/.ssh). The "remote" files are
 * therefore visible on this machine, which lets the tests verify every remote change on disk.
 */
import { existsSync, mkdirSync, readFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { type Locator, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import {
  answerDialogs,
  dialogCalls,
  runFromPalette,
  runInTerminal,
  terminalText,
  waitForPrompt,
  type VtApp,
} from './helpers/app';
import {
  addSshWorkspace,
  captureNextMenu,
  expectNoSshProcesses,
  lastMenuIds,
  launchWithSsh,
} from './helpers/ssh';
import { PASSPHRASE, startSshd, type TestSshd } from './helpers/sshd';

let sshd: TestSshd;
/** App data dirs of the test: no ssh process may mention them once the server is gone. */
let homes: string[] = [];

test.beforeEach(async () => {
  homes = [];
  sshd = await startSshd({ fakeTmux: test.info().title.includes('tmux') });
});

test.afterEach(async () => {
  // Masters outlive the app by design (ControlPersist); they end with their server connection.
  await sshd.stop();
  for (const home of homes) await expectNoSshProcesses(home);
});

async function launch(
  options: Parameters<typeof launchWithSsh>[1] = {},
): ReturnType<typeof launchWithSsh> {
  const vt = await launchWithSsh(sshd, options);
  homes.push(vt.home);
  return vt;
}

const badge = (page: Page): Locator => page.locator('.ssh-badge').first();

test('add an SSH workspace: dialog, remote terminal, status UI', async () => {
  mkdirSync(join(sshd.remoteRoot, 'alpha', 'inner'), { recursive: true });
  mkdirSync(join(sshd.remoteRoot, 'beta'));
  const vt = await launch();
  try {
    const { page, app } = vt;
    await page.getByRole('button', { name: 'Connect to SSH Host…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Connect to SSH Host' });
    // Concrete aliases from the config (incl. the Include'd one); wildcards are not offered.
    await expect(dialog.getByRole('option')).toHaveCount(6);
    await expect(dialog.getByRole('option').first()).toContainText('vt-inc');
    await dialog.getByRole('combobox').fill('nope host');
    await expect(dialog.getByRole('alert')).toHaveText('This is not a valid host name or address.');
    await dialog.getByRole('combobox').fill('vt-te');
    await expect(dialog.getByRole('option')).toHaveText([
      /vt-test.*127\.0\.0\.1/,
      'Connect to vt-te',
    ]);
    await dialog.getByRole('combobox').press('Enter');
    await expect(dialog.getByRole('status')).toHaveText('Connected to vt-test');

    // Folder: prefilled with the remote home, validated live, browsable.
    const field = dialog.getByLabel('Remote folder');
    await expect(field).not.toHaveValue('');
    await field.fill(join(sshd.remoteRoot, 'missing'));
    await expect(dialog.getByText('This folder does not exist on vt-test.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Add Workspace' })).toBeDisabled();
    await field.fill('relative/path');
    await expect(dialog.getByText('Enter a full path starting with /.')).toBeVisible();
    await field.fill(sshd.remoteRoot);
    await expect(dialog.getByText('Folder found')).toBeVisible();
    await dialog.getByRole('button', { name: 'Browse…' }).click();
    const folders = dialog.getByRole('group', { name: `Folders in ${sshd.remoteRoot}` });
    await expect(folders.locator('.ssh-folders__item')).toHaveText(['alpha', 'beta']);
    await folders.getByRole('button', { name: 'alpha' }).click();
    await expect(field).toHaveValue(join(sshd.remoteRoot, 'alpha'));
    await expect(
      dialog
        .getByRole('group', { name: /Folders in .*alpha$/ })
        .getByRole('button', { name: 'inner' }),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Parent Folder' }).click();
    await expect(field).toHaveValue(sshd.remoteRoot);
    await dialog.getByRole('button', { name: 'Add Workspace' }).click();
    await expect(dialog).toBeHidden();

    // Sidebar row + badge, status bar.
    await expect(page.locator('.sidebar-workspace__name')).toHaveText(['remote']);
    await expect(badge(page)).toHaveAttribute('data-ssh-state', 'connected');
    await expect(
      page.getByRole('button', { name: 'SSH connection to vt-test: Connected' }),
    ).toBeVisible();

    // The terminal runs on the remote host, in the remote root.
    await expect.poll(() => terminalText(page), { timeout: 15_000 }).toContain('remote:');
    await runInTerminal(page, 'echo "hello-$((40+2))" > marker.txt; echo done-$PWD');
    await expect.poll(() => terminalText(page)).toContain(`done-${sshd.remoteRoot}`);
    expect(readFileSync(join(sshd.remoteRoot, 'marker.txt'), 'utf8')).toBe('hello-42\n');
    // The local ssh process's cwd is never shown as the remote directory.
    await expect(page.locator('.status-bar__cwd')).toHaveText(sshd.remoteRoot);

    // Explorer gate: connected → shows the explorer (with the "no live updates" note).
    await page.keyboard.press('Alt+Meta+B');
    await expect(page.locator('[data-ssh-gate="connected"]')).toBeVisible();
    // Unsupported actions are hidden for remote workspaces.
    await captureNextMenu(app, null);
    await page.locator('.sidebar-workspace__row').first().click({ button: 'right' });
    await expect.poll(() => lastMenuIds(app)).toContain('ssh:disconnect');
    expect(await lastMenuIds(app)).not.toContain('reveal');
    expect(await lastMenuIds(app)).not.toContain('ssh:tmux'); // tmux is not installed remotely
  } finally {
    await vt.dispose();
  }
});

test('remote roots by their real path: a link to / asks, a link to a workspace focuses it (round 3 N13)', async () => {
  mkdirSync(join(sshd.remoteRoot, 'gamma'), { recursive: true });
  symlinkSync('/', join(sshd.remoteRoot, 'to-root'));
  symlinkSync(join(sshd.remoteRoot, 'gamma'), join(sshd.remoteRoot, 'to-gamma'));
  const vt = await launch();
  try {
    const { page, app } = vt;
    await addSshWorkspace(page, 'vt-test', join(sshd.remoteRoot, 'gamma'));
    const rows = page.locator('.sidebar-workspace__row');
    await expect(rows).toHaveCount(1);
    // The same folder under another name focuses the existing workspace.
    await addSshWorkspace(page, 'vt-test', join(sshd.remoteRoot, 'to-gamma'));
    await expect(rows).toHaveCount(1);

    // A link to the remote "/" asks first; declining keeps the dialog open, adds nothing.
    await answerDialogs(app, 1);
    await page.keyboard.press('Shift+Meta+O');
    const dialog = page.getByRole('dialog', { name: 'Connect to SSH Host' });
    await dialog.getByRole('combobox').fill('vt-test');
    await dialog.getByRole('combobox').press('Enter');
    await expect(dialog.getByRole('status')).toHaveText('Connected to vt-test');
    await dialog.getByLabel('Remote folder').fill(join(sshd.remoteRoot, 'to-root'));
    await expect(dialog.getByText('Folder found')).toBeVisible();
    await dialog.getByRole('button', { name: 'Add Workspace' }).click();
    await expect.poll(async () => (await dialogCalls(app)).length).toBe(1);
    expect((await dialogCalls(app))[0]?.message).toContain('vt-test');
    await expect(dialog).toBeVisible();
    await expect(rows).toHaveCount(1);
  } finally {
    await vt.dispose();
  }
});

test('connection lost → overlay with reason → Reconnect; relaunch re-attaches the session', async () => {
  const vt = await launch();
  let relaunched: VtApp | null = null;
  try {
    const { page } = vt;
    await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
    await waitForPrompt(page);
    await runInTerminal(page, 'echo before-drop');
    await expect.poll(() => terminalText(page)).toContain('before-drop');

    // The network connection dies (server side killed).
    sshd.dropConnections();
    const overlay = page.locator('.ssh-exit');
    await expect(overlay).toBeVisible({ timeout: 15_000 });
    await expect(overlay).toContainText('Connection lost');
    // The remote prompt is not presented as the reason (the master died without a message).
    await expect(overlay.locator('.ssh-exit__reason')).toHaveCount(0);
    await expect(badge(page)).toHaveAttribute('data-ssh-state', 'lost');
    await expect(page.locator('.ssh-status')).toHaveAttribute('data-ssh-state', 'lost');

    // Reconnect with the keyboard (↩ on the focused, exited terminal).
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    await page.keyboard.press('Enter');
    await expect(overlay).toBeHidden();
    await waitForPrompt(page);
    await expect(badge(page)).toHaveAttribute('data-ssh-state', 'connected');
    await runInTerminal(page, 'echo after-reconnect');
    await expect.poll(() => terminalText(page)).toContain('after-reconnect');

    // Quit (sessions keep running in the daemon, the ssh client with them) and relaunch.
    await vt.quit();
    relaunched = await launch({ home: vt.home });
    const again = relaunched.page;
    await expect.poll(() => terminalText(again), { timeout: 15_000 }).toContain('after-reconnect');
    await expect(again.locator('.terminal-item__status')).toHaveCount(0);
    await runInTerminal(again, 'echo still-$((1+1))');
    await expect.poll(() => terminalText(again)).toContain('still-2');
    await expect(badge(again)).toHaveAttribute('data-ssh-state', 'connected');
  } finally {
    await (relaunched ?? vt).dispose();
  }
});

test('automatic reconnect with backoff after a dropped connection', async () => {
  const vt = await launch({ settings: { 'ssh.autoReconnect': true } });
  try {
    const { page } = vt;
    await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
    await waitForPrompt(page);
    sshd.dropConnections();
    const overlay = page.locator('.ssh-exit');
    await expect(overlay).toHaveAttribute('data-reconnecting', 'true', { timeout: 15_000 });
    await expect(overlay).toContainText('Reconnecting in 1 s…');
    await expect(overlay).toBeHidden({ timeout: 10_000 });
    await waitForPrompt(page);
    await expect(badge(page)).toHaveAttribute('data-ssh-state', 'connected');
  } finally {
    await vt.dispose();
  }
});

test('a saved command that fails is never run again by itself, whatever automatic reconnect says', async () => {
  const runs = join(sshd.remoteRoot, 'runs.txt');
  const vt = await launch({
    settings: {
      'ssh.autoReconnect': true,
      savedCommands: [
        {
          id: 'deploy',
          name: 'Deploy',
          command: `echo run >> '${runs}'; exit 255`,
          folder: 'workspace',
        },
      ],
    },
  });
  try {
    const { page } = vt;
    await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
    await waitForPrompt(page);
    await runFromPalette(page, 'Run: Deploy');
    const overlay = page.locator('.ssh-exit');
    await expect(overlay).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => readFileSync(runs, 'utf8')).toBe('run\n');
    // A plain terminal would have started again after one second.
    await page.waitForTimeout(3000);
    await expect(overlay).toBeVisible();
    await expect(overlay).not.toHaveAttribute('data-reconnecting', 'true');
    expect(readFileSync(runs, 'utf8')).toBe('run\n');
    // The button runs it again: that is the user's decision.
    await overlay.getByRole('button').first().click();
    await expect.poll(() => readFileSync(runs, 'utf8'), { timeout: 20_000 }).toBe('run\nrun\n');
  } finally {
    await vt.dispose();
  }
});

test('passphrase sign-in happens in the terminal; the explorer gate continues by itself', async () => {
  const vt = await launch();
  try {
    const { page } = vt;
    await page.keyboard.press('Shift+Meta+O');
    const dialog = page.getByRole('dialog', { name: 'Connect to SSH Host' });
    await dialog.getByRole('combobox').fill('vt-pass');
    await dialog.getByRole('combobox').press('Enter');
    const notice = dialog.getByRole('alert');
    await expect(notice).toContainText('vt-pass needs you to sign in');
    await expect(notice).toContainText('Permission denied');
    await expect(dialog.getByRole('button', { name: 'Sign In in Terminal' })).toBeDisabled();
    await dialog.getByLabel('Remote folder').fill(sshd.remoteRoot);
    await dialog.getByRole('button', { name: 'Sign In in Terminal' }).click();
    await expect(dialog).toBeHidden();

    await page.keyboard.press('Alt+Meta+B');
    const gate = page.locator('.ssh-gate');
    await expect.poll(() => terminalText(page), { timeout: 15_000 }).toContain('Enter passphrase');
    await expect(badge(page)).toHaveAttribute('data-ssh-state', 'needs-auth');
    await expect(gate).toHaveAttribute('data-ssh-gate', 'needs-auth');
    await expect(gate).toContainText('Sign in in the terminal');
    // The user types the passphrase into the terminal; the app never handles it otherwise.
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    await page.keyboard.type(PASSPHRASE);
    await page.keyboard.press('Enter');
    await waitForPrompt(page);
    await expect(badge(page)).toHaveAttribute('data-ssh-state', 'connected');
    await expect(page.locator('[data-ssh-gate="connected"]')).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('host key problems and unreachable hosts are explained, never auto-accepted', async () => {
  const vt = await launch();
  try {
    const { page } = vt;
    await page.keyboard.press('Shift+Meta+O');
    const dialog = page.getByRole('dialog', { name: 'Connect to SSH Host' });
    const pick = async (alias: string): Promise<void> => {
      if (await dialog.getByRole('button', { name: 'Change Host' }).isVisible())
        await dialog.getByRole('button', { name: 'Change Host' }).click();
      await dialog.getByRole('combobox').fill(alias);
      await dialog.getByRole('combobox').press('Enter');
    };
    await pick('vt-unknown');
    await expect(dialog.getByRole('alert')).toContainText('vt-unknown is not a known host yet');
    await expect(dialog.getByRole('alert')).toContainText('Host key verification failed');
    await expect(dialog.getByRole('button', { name: 'Sign In in Terminal' })).toBeVisible();
    expect(readFileSync(join(sshd.dir, 'known_hosts_empty'), 'utf8')).toBe('');

    await pick('vt-changed');
    await expect(dialog.getByRole('alert')).toContainText('The host key of vt-changed has changed');
    await expect(dialog.getByRole('alert')).toContainText(
      /has changed|Host key verification failed/,
    );
    await expect(dialog.getByRole('button', { name: 'Sign In in Terminal' })).toHaveCount(0);
    await expect(dialog.getByRole('button', { name: 'Try Again' })).toBeVisible();

    await pick('vt-down');
    await expect(dialog.getByRole('alert')).toContainText('vt-down cannot be reached');
    await expect(dialog.getByRole('alert')).toContainText('Connection refused');
    await dialog.getByRole('button', { name: 'Try Again' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Connection refused');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(page.locator('.sidebar-workspace__row')).toHaveCount(0);

    // A terminal sign-in for an unknown host shows ssh's own fingerprint question.
    await page.keyboard.press('Shift+Meta+O');
    await pick('vt-unknown');
    await dialog.getByLabel('Remote folder').fill(sshd.remoteRoot);
    await dialog.getByRole('button', { name: 'Sign In in Terminal' }).click();
    await expect
      .poll(() => terminalText(page), { timeout: 15_000 })
      .toContain('Are you sure you want to continue connecting');
    await expect(badge(page)).toHaveAttribute('data-ssh-state', 'needs-auth');
    expect(readFileSync(join(sshd.dir, 'known_hosts_empty'), 'utf8')).toBe('');
  } finally {
    await vt.dispose();
  }
});

test('a local file dropped on an SSH terminal shows a hint instead of pasting a local path', async () => {
  const vt = await launch();
  try {
    const { page } = vt;
    await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
    await waitForPrompt(page);
    const transfer = await page.evaluateHandle(() => {
      const data = new DataTransfer();
      data.items.add(new File(['x'], 'local-secret-name.txt', { type: 'text/plain' }));
      return data;
    });
    const terminal = page.locator('.terminal-item').first();
    await terminal.dispatchEvent('dragover', { dataTransfer: transfer });
    await expect(page.locator('.ssh-drop-hint')).toHaveText(
      'This terminal runs on vt-test. Drop files on the file explorer to upload them there.',
    );
    await terminal.dispatchEvent('drop', { dataTransfer: transfer });
    await expect(page.locator('.ssh-drop-hint')).toHaveCount(0);
    expect(await terminalText(page)).not.toContain('local-secret-name');
  } finally {
    await vt.dispose();
  }
});

test('tmux option (offered only when tmux exists) wraps new terminals; closing ends the tmux session', async () => {
  const vt = await launch();
  try {
    const { page, app } = vt;
    await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
    await waitForPrompt(page);
    await captureNextMenu(app, 'ssh:tmux');
    await page.locator('.sidebar-workspace__row').first().click({ button: 'right' });
    await expect.poll(() => lastMenuIds(app)).toContain('ssh:tmux');
    await page.keyboard.press('Meta+T');
    await expect
      .poll(() => terminalText(page), { timeout: 15_000 })
      .toMatch(/FAKE-TMUX new-session -A -s vterm-[A-Za-z0-9]+/);
    const session = /vterm-([A-Za-z0-9]+)/.exec(await terminalText(page))?.[1];
    await page.keyboard.press('Meta+W');
    await expect
      .poll(() =>
        existsSync(join(sshd.dir, 'tmux.log'))
          ? readFileSync(join(sshd.dir, 'tmux.log'), 'utf8')
          : '',
      )
      .toContain(`kill-session -t vterm-${session ?? ''}`);
  } finally {
    await vt.dispose();
  }
});

test('disconnect asks first, ends the host’s terminals; Connect from the explorer comes back', async () => {
  const vt = await launch();
  try {
    const { page, app } = vt;
    await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
    await waitForPrompt(page);
    await answerDialogs(app, 0);
    await captureNextMenu(app, 'disconnect');
    await page.locator('.ssh-status').click();
    await expect(badge(page)).toHaveAttribute('data-ssh-state', 'disconnected');
    await expect(page.locator('.ssh-exit')).toBeVisible({ timeout: 15_000 });

    await page.keyboard.press('Alt+Meta+B');
    const gate = page.locator('.ssh-gate');
    await expect(gate).toContainText('Not connected to vt-test');
    await gate.getByRole('button', { name: 'Connect' }).click();
    await expect(page.locator('[data-ssh-gate="connected"]')).toBeVisible();
    await expect(badge(page)).toHaveAttribute('data-ssh-state', 'connected');
  } finally {
    await vt.dispose();
  }
});

test('Czech: dialog and states are localised', async () => {
  const vt = await launch({ settings: { language: 'cs' } });
  try {
    const { page } = vt;
    await page.keyboard.press('Shift+Meta+O');
    const dialog = page.getByRole('dialog', { name: 'Připojit se k serveru SSH' });
    await dialog.getByRole('combobox').fill('vt-test');
    await dialog.getByRole('combobox').press('Enter');
    await expect(dialog.getByRole('status')).toHaveText('Připojeno k vt-test');
    await dialog.getByLabel('Vzdálená složka').fill(sshd.remoteRoot);
    await expect(dialog.getByText('Složka nalezena')).toBeVisible();
    await dialog.getByRole('button', { name: 'Přidat pracovní prostor' }).click();
    await expect(
      page.getByRole('button', { name: 'Spojení SSH k vt-test: Připojeno' }),
    ).toBeVisible();
  } finally {
    await vt.dispose();
  }
});
