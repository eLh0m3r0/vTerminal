/**
 * "Recovered sessions" (review round 2 M13, release items A1–A3): sessions that no layout shows
 * come back in terminal-only workspaces without a folder — one for this Mac and one per SSH
 * host, so an SSH session stays SSH (Reconnect goes over ssh into its folder, closing it ends its
 * remote tmux session) — with titles that name what they run.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../src/daemon/client';
import {
  answerDialogs,
  createHome,
  dialogCalls,
  endDaemon,
  launchApp,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';
import {
  addSshWorkspace,
  captureNextMenu,
  expectNoSshProcesses,
  lastMenuIds,
  launchWithSsh,
} from './helpers/ssh';
import { startSshd, type TestSshd } from './helpers/sshd';

const DAMAGED_STATE = '{ "version": 2, "workspaces": [ broken';

test.describe('SSH sessions', () => {
  let sshd: TestSshd;
  let home: string | null = null;

  test.beforeEach(async () => {
    sshd = await startSshd({ fakeTmux: test.info().title.includes('tmux') });
  });

  test.afterEach(async () => {
    await sshd.stop();
    if (home !== null) await expectNoSshProcesses(home);
  });

  test('a recovered SSH session stays on its host: no folder, no search, Reconnect over ssh', async () => {
    const first = await launchWithSsh(sshd);
    home = first.home;
    let second: Awaited<ReturnType<typeof launchWithSsh>> | null = null;
    try {
      await addSshWorkspace(first.page, 'vt-test', sshd.remoteRoot);
      await waitForPrompt(first.page);
      await runInTerminal(first.page, 'echo remote-$((40+2))');
      await expect.poll(() => terminalText(first.page)).toContain('remote-42');
      await first.quit();
      // The layout is lost (it could not be read): the session itself keeps running.
      writeFileSync(homeLayout(first.home).stateFile, DAMAGED_STATE);

      second = await launchWithSsh(sshd, { home: first.home });
      const { page } = second;
      const names = page.locator('.sidebar-workspace__name');
      await expect(names).toHaveText(['Recovered sessions on vt-test']);
      await names.first().click();
      await expect.poll(() => terminalText(page)).toContain('remote-42');
      // It names what it runs and where, and has no folder of its own.
      await expect(page.locator('.tab').first()).toContainText(
        `ssh — ${sshd.remoteRoot.slice(sshd.remoteRoot.lastIndexOf('/') + 1)}`,
      );
      await page.keyboard.press('Shift+Meta+E');
      await expect(page.locator('[data-explorer-terminal="remote"]')).toBeVisible();
      await expect(page.locator('.explorer-tree')).toHaveCount(0);
      await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
      // ⇧⌘F has nothing to search here: no search item opens.
      await page.keyboard.press('Shift+Meta+F');
      await expect(page.locator('.search-view')).toHaveCount(0);

      // The remote shell ends; Reconnect starts a new one on the same host, in its folder.
      await runInTerminal(page, 'exit');
      const overlay = page.locator('.ssh-exit');
      await expect(overlay).toBeVisible({ timeout: 15_000 });
      await overlay.getByRole('button', { name: /^Reconnect/ }).click();
      await expect(overlay).toBeHidden();
      await waitForPrompt(page);
      await runInTerminal(page, 'echo "at:$(pwd):${SSH_CONNECTION:+ssh}"');
      await expect.poll(() => terminalText(page)).toContain(`at:${sshd.remoteRoot}:ssh`);
    } finally {
      await (second ?? first).dispose();
    }
  });

  test('closing a recovered tmux session ends the remote tmux session', async () => {
    const first = await launchWithSsh(sshd);
    home = first.home;
    let second: Awaited<ReturnType<typeof launchWithSsh>> | null = null;
    try {
      const { page, app } = first;
      await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
      await waitForPrompt(page);
      await captureNextMenu(app, 'ssh:tmux');
      await page.locator('.sidebar-workspace__row').first().click({ button: 'right' });
      await expect.poll(() => lastMenuIds(app)).toContain('ssh:tmux');
      await page.keyboard.press('Meta+T');
      await expect
        .poll(() => terminalText(page), { timeout: 15_000 })
        .toMatch(/FAKE-TMUX new-session -A -s vterm-[A-Za-z0-9]+/);
      const session = /vterm-([A-Za-z0-9]+)/.exec(await terminalText(page))?.[1] ?? '';
      expect(session).not.toBe('');
      // Only the tmux terminal is left to be recovered.
      await page.locator('.tab').first().click();
      await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
      await page.keyboard.press('Meta+W');
      await expect(page.locator('.tab')).toHaveCount(1);
      await first.quit();
      writeFileSync(homeLayout(first.home).stateFile, DAMAGED_STATE);

      second = await launchWithSsh(sshd, { home: first.home });
      const again = second.page;
      await expect(again.locator('.sidebar-workspace__name')).toHaveText([
        'Recovered sessions on vt-test',
      ]);
      await again.locator('.sidebar-workspace__name').click();
      await expect.poll(() => terminalText(again)).toContain(`vterm-${session}`);
      await again.locator('[data-terminal] .xterm-helper-textarea').first().focus();
      await again.keyboard.press('Meta+W');
      const log = join(sshd.dir, 'tmux.log');
      await expect
        .poll(() => (existsSync(log) ? readFileSync(log, 'utf8') : ''), { timeout: 15_000 })
        .toContain(`kill-session -t vterm-${session}`);
    } finally {
      await (second ?? first).dispose();
    }
  });
});

test('local orphans: titled by program and folder; an SSH session of unknown host offers no Restart', async () => {
  const home = createHome();
  try {
    const first = await launchApp({ home });
    await first.page.getByText('No workspaces yet').waitFor();
    await expect.poll(() => existsSync(homeLayout(home).socket)).toBe(true);
    const client = await DaemonClient.connect(homeLayout(home).socket);
    try {
      const spec = { cwd: '/', env: { PATH: '/usr/bin:/bin' }, cols: 80, rows: 24 };
      await client.request('create', {
        id: 'orphanSh',
        spec: { ...spec, file: '/bin/sh', args: ['-c', 'echo local-orphan; exec cat'] },
        scrollback: 100,
      });
      // An ssh client nobody recorded (e.g. started by an older version): host unknown.
      await client.request('create', {
        id: 'orphanSsh',
        spec: { ...spec, file: '/usr/bin/ssh', args: ['-V'] },
        scrollback: 100,
      });
      await expect
        .poll(async () => (await client.request('info', { id: 'orphanSsh' })).status)
        .toBe('exited');
      await first.quit();

      const second = await launchApp({ home });
      const { page } = second;
      try {
        await expect(page.locator('.sidebar-workspace__name')).toHaveText(['Recovered sessions']);
        await page.locator('.sidebar-workspace__name').click();
        const tabs = page.locator('.tab');
        // `exec cat` put cat in front of the shell: the title names it.
        await expect(tabs).toHaveText([/^cat — \/$/, /^ssh — remote session$/]);
        await expect.poll(() => terminalText(page)).toContain('local-orphan');

        await tabs.nth(1).click();
        const bar = page.locator('.exit-overlay');
        await expect(bar).toContainText('vTerminal does not know its host');
        await expect(bar.getByRole('button', { name: /Restart/ })).toHaveCount(0);
        // ↩ (Restart) does nothing to it either: the session stays as it was.
        await page.locator('[data-terminal] .xterm-helper-textarea').last().focus();
        await page.keyboard.press('Enter');
        await expect(bar).toContainText('vTerminal does not know its host');
        expect((await client.request('info', { id: 'orphanSsh' })).status).toBe('exited');

        // Closing its last tab removes the terminal-only workspace.
        await bar.getByRole('button', { name: /Close/ }).click();
        await tabs.first().click();
        await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
        await page.keyboard.press('Meta+W');
        await expect(page.locator('.sidebar-workspace__name')).toHaveCount(0);
        await expect
          .poll(async () => (await client.request('list', {})).map((s) => s.id))
          .toEqual([]);
      } finally {
        await second.quit();
      }
    } finally {
      client.close();
    }
  } finally {
    await endDaemon(home);
  }
});

test('opening the home folder or the disk as a workspace asks once, explaining what it means', async () => {
  const vt = await launchApp();
  try {
    const { app, page } = vt;
    await page.getByText('No workspaces yet').waitFor();
    const openFolder = (path: string): Promise<void> =>
      app.evaluate(({ app: electronApp }, folder) => {
        electronApp.emit('open-file', { preventDefault: () => undefined }, folder);
      }, path);
    const home = await app.evaluate(({ app: electronApp }) => electronApp.getPath('home'));

    // Declined: nothing is created (the real home folder is never listed by this test).
    await answerDialogs(app, 1);
    await openFolder(home);
    await expect.poll(async () => (await dialogCalls(app)).length).toBe(1);
    const [asked] = await dialogCalls(app);
    expect(asked?.message).toBe('Open “~” as a workspace?');
    expect(asked?.detail).toContain('is your home folder');
    expect(asked?.detail).toContain('can be opened, changed, renamed, moved or deleted');
    await expect(page.getByText('No workspaces yet')).toBeVisible();

    // Confirmed: the workspace is added, and opening it again does not ask again.
    await answerDialogs(app, 0);
    await openFolder('/');
    await expect(page.locator('.sidebar-workspace__name')).toHaveCount(1);
    expect((await dialogCalls(app))[0]?.detail).toContain('“/” is the whole disk.');
    await openFolder('/');
    await expect(page.locator('.sidebar-workspace__name')).toHaveCount(1);
    expect(await dialogCalls(app)).toHaveLength(1);
  } finally {
    await vt.dispose();
  }
});
