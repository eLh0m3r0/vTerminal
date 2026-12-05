import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, test } from './helpers/test';
import type { VtermBridge } from '@shared/ipc/contract';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../src/daemon/client';
import {
  answerDialogs,
  createHome,
  dialogCalls,
  endDaemon,
  launchApp,
  launchWithWorkspace,
  paneCount,
  repoRoot,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';

const electronBinary = join(
  repoRoot,
  'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron',
);

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function daemonPid(home: string): Promise<number> {
  const client = await DaemonClient.connect(homeLayout(home).socket);
  const pid = client.daemonPid;
  client.close();
  return pid;
}

test('sessions keep running after quit and re-attach with their scrollback and layout', async () => {
  const first = await launchWithWorkspace();
  const { home } = first;
  try {
    await runInTerminal(first.page, 'echo marker-$((6*7))');
    await expect.poll(() => terminalText(first.page)).toContain('marker-42');
    await first.page.keyboard.press('Meta+D');
    await waitForPrompt(first.page, 1);
    const pid = await daemonPid(home);
    await first.quit();

    // The daemon is the Electron binary in node mode, detached from the (now gone) app.
    const command = execFileSync('/bin/ps', ['-o', 'ppid=,comm=', '-p', String(pid)], {
      encoding: 'utf8',
    }).trim();
    expect(command).toMatch(/^1\s/);
    const executable = execFileSync(
      '/usr/sbin/lsof',
      ['-a', '-p', String(pid), '-d', 'txt', '-Fn'],
      { encoding: 'utf8' },
    );
    expect(executable).toContain(electronBinary);

    const second = await launchApp({ home });
    try {
      await expect.poll(() => paneCount(second.page)).toBe(2);
      await expect.poll(() => terminalText(second.page, 0)).toContain('marker-42');
      // Restore is explicit: each terminal says it was still running and got reattached.
      await expect(second.page.locator('.restore-marker[data-restore="reattached"]')).toHaveCount(
        2,
      );
      await expect(second.page.locator('.restore-marker').first()).toHaveText(
        'Session still running — reattached',
      );
      // …and the marker goes away by itself.
      await expect(second.page.locator('.restore-marker')).toHaveCount(0, { timeout: 10_000 });
      expect(await daemonPid(home)).toBe(pid);
      await runInTerminal(second.page, 'echo still-$((1+1))');
      await expect.poll(() => terminalText(second.page, 0)).toContain('still-2');
    } finally {
      await second.quit();
    }
  } finally {
    await endDaemon(home);
  }
});

test('after a reboot (daemon SIGTERM) terminals come back in their cwd with old scrollback', async () => {
  const first = await launchWithWorkspace();
  const { home } = first;
  try {
    await runInTerminal(first.page, 'cd /usr/bin && echo before-$((2+3))');
    await expect.poll(() => terminalText(first.page)).toContain('before-5');
    await expect(first.page.locator('.status-bar__cwd')).toHaveText('/usr/bin');
    await first.quit();
    const pid = await daemonPid(home);
    process.kill(pid, 'SIGTERM');
    // The socket goes first (a client arriving now must start a fresh daemon); the snapshots
    // are written before the process ends.
    await expect.poll(() => existsSync(homeLayout(home).socket)).toBe(false);
    await expect.poll(() => processAlive(pid), { timeout: 10_000 }).toBe(false);
    expect(
      readdirSync(homeLayout(home).sessionsDir).filter((name) => name.endsWith('.json')),
    ).toHaveLength(1);

    const second = await launchApp({ home });
    try {
      await expect.poll(() => terminalText(second.page)).toContain('Session restored');
      await expect(second.page.locator('.restore-marker[data-restore="restored"]')).toHaveText(
        'Restored — previous process ended',
      );
      const text = await terminalText(second.page);
      expect(text.indexOf('before-5')).toBeLessThan(text.indexOf('Session restored'));
      await waitForPrompt(second.page);
      await runInTerminal(second.page, 'pwd');
      await expect.poll(() => terminalText(second.page)).toMatch(/\n\/usr\/bin\n/);
      expect(await daemonPid(home)).not.toBe(pid);
    } finally {
      await second.quit();
    }
  } finally {
    await endDaemon(home);
  }
});

test('a corrupt state.json is moved aside, defaults are used and the user is told', async () => {
  const vt = await launchApp({ stateFile: '{ this is not json' });
  try {
    await expect(
      vt.page
        .getByRole('alert')
        .or(vt.page.getByRole('status'))
        .filter({ hasText: 'could not be read' }),
    ).toBeVisible();
    expect(readdirSync(vt.home).some((name) => name.startsWith('state.json.corrupt-'))).toBe(true);
    await expect(vt.page.getByText('No workspaces yet')).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('settings.json edits apply live; writes keep unknown keys', async () => {
  const vt = await launchWithWorkspace({ settings: { 'future.option': { keep: true } } });
  try {
    const file = homeLayout(vt.home).settingsFile;
    const current = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(
      file,
      JSON.stringify({ ...current, language: 'cs', 'appearance.colorScheme': 'dark' }, null, 2),
    );
    await expect(vt.page.locator('.sidebar__section-title')).toHaveText('Pracovní prostory');
    await expect(vt.page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const menuLabels = await vt.app.evaluate(
      ({ Menu }) => Menu.getApplicationMenu()?.items.map((item) => item.label) ?? [],
    );
    expect(menuLabels).toContain('Úpravy');

    const result = await vt.page.evaluate(() =>
      (window as unknown as { vterm: VtermBridge }).vterm.settings.set(
        'appearance.colorScheme',
        'light',
      ),
    );
    expect(result.ok).toBe(true);
    await expect(vt.page.locator('html')).toHaveAttribute('data-theme', 'light');
    const written = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    expect(written['future.option']).toEqual({ keep: true });
    expect(written.language).toBe('cs');

    // Invalid JSON while editing keeps the last good settings (and the file where it is).
    writeFileSync(file, '{ "language": "en", ');
    // The notice says where the error is (line, column), not what the JSON parser said.
    await expect(
      vt.page.getByText('V souboru settings.json je chyba na řádku 1, sloupci 21', {
        exact: false,
      }),
    ).toBeVisible();
    await expect(vt.page.locator('.sidebar__section-title')).toHaveText('Pracovní prostory');
    expect(existsSync(file)).toBe(true);
  } finally {
    await vt.dispose();
  }
});

test('window bounds and sidebar widths are restored', async () => {
  const first = await launchWithWorkspace();
  const { home } = first;
  try {
    // Unique position: macOS shifts a window that would open exactly on top of another one
    // (other tests' windows run in parallel). Inside the work area and clear of its left edge:
    // macOS moves a window that would be shown under the Dock, the menu bar or the Stage
    // Manager strip (which keeps windows at x ≥ ~220 and is not part of `workArea`).
    const area = await first.app.evaluate(({ screen }) => screen.getPrimaryDisplay().workArea);
    const wanted = {
      x: area.x + 260 + Math.floor(Math.random() * Math.max(1, area.width - 1111 - 280)),
      y: area.y + 20 + Math.floor(Math.random() * Math.max(1, area.height - 777 - 40)),
      width: 1111,
      height: 777,
    };
    await first.app.evaluate(({ BrowserWindow }, bounds) => {
      BrowserWindow.getAllWindows()[0]?.setBounds(bounds);
    }, wanted);
    await first.page.keyboard.press('Alt+Meta+B');
    await expect(first.page.locator('.right-sidebar')).toBeVisible();
    await first.page.waitForTimeout(600); // the window-state debounce is part of what is tested
    await first.quit();
    const second = await launchApp({ home });
    try {
      const bounds = await second.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0]?.getBounds(),
      );
      expect(bounds).toEqual(wanted);
      await expect(second.page.locator('.right-sidebar')).toBeVisible();
    } finally {
      await second.quit();
    }
  } finally {
    await endDaemon(home);
  }
});

test('a second launch focuses the running app and opens its folder as a workspace', async () => {
  const vt = await launchWithWorkspace();
  try {
    const other = join(vt.home, 'other-project');
    mkdirSync(other);
    const second = spawn(electronBinary, [repoRoot, other], {
      cwd: repoRoot,
      env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', VTERM_HOME: vt.home },
      stdio: 'ignore',
    });
    const exitCode = await new Promise<number | null>((resolve) => second.on('exit', resolve));
    expect(exitCode).toBe(0);
    await expect(vt.page.locator('.sidebar-workspace__name')).toHaveText([
      'project',
      'other-project',
    ]);
    await waitForPrompt(vt.page);
  } finally {
    await vt.dispose();
  }
});

test('sessions that no layout shows are recovered into a workspace and ended only by the user', async () => {
  const home = createHome();
  try {
    const first = await launchApp({ home });
    await first.page.getByText('No workspaces yet').waitFor();
    // The app connects (starting the daemon) in the background of the first paint.
    await expect.poll(() => existsSync(homeLayout(home).socket)).toBe(true);
    const client = await DaemonClient.connect(homeLayout(home).socket);
    try {
      const orphan = await client.request('create', {
        id: 'orphan1',
        spec: {
          file: '/bin/sh',
          args: ['-c', 'echo orphan-$((6*7)); exec cat'],
          cwd: '/',
          env: { PATH: '/usr/bin:/bin' },
          cols: 80,
          rows: 24,
        },
        scrollback: 100,
      });
      expect(orphan.status).toBe('running');
      await first.quit();
      const second = await launchApp({ home });
      const { page } = second;
      // The notice lives 5 s; on a loaded machine polling could miss it, so the page records it.
      const notice = page.evaluate(
        () =>
          new Promise<string>((resolve) => {
            const found = (): boolean => {
              const toast = [...document.querySelectorAll('.toast')].find((element) =>
                element.textContent.includes('Recovered sessions'),
              );
              if (toast) resolve(toast.textContent);
              return toast !== undefined;
            };
            if (found()) return;
            const observer = new MutationObserver(() => {
              if (found()) observer.disconnect();
            });
            observer.observe(document.body, { childList: true, subtree: true });
          }),
      );
      // Shown, not ended: a workspace of its own and a notice that says so. Being the only
      // workspace it is selected: the centre never says "No workspaces yet" (QA Q5).
      await expect(page.locator('.sidebar-workspace__name')).toHaveText(['Recovered sessions']);
      await expect(page.getByText('No workspaces yet')).toHaveCount(0);
      await expect(page.locator('.sidebar-workspace--active')).toHaveCount(1);
      expect(await notice).toContain('1 running session was not shown in any workspace');
      expect((await client.request('info', { id: 'orphan1' })).pid).toBe(orphan.pid);
      await page.locator('.sidebar-workspace__name').click();
      await expect.poll(() => terminalText(page)).toContain('orphan-42');
      // It says what happened, has a marker of its own in the sidebar, and its explorer does not
      // list the disk its shell is in unless asked to (an over-broad folder).
      await expect(page.locator('.restore-marker[data-restore="recovered"]')).toContainText(
        'this session was in no workspace',
      );
      await expect(page.locator(".sidebar-workspace[data-kind='sessions']")).toHaveCount(1);
      await page.keyboard.press('Shift+Meta+E');
      await expect(page.locator('[data-explorer-terminal="broad"]')).toBeVisible();
      await expect(page.locator('.explorer-tree')).toHaveCount(0);
      await page.keyboard.press('Alt+Meta+B');
      // Recovering again at the next start does not duplicate it.
      await second.quit();
      const third = await launchApp({ home });
      await expect(third.page.locator('.sidebar-workspace__name')).toHaveText([
        'Recovered sessions',
      ]);
      await third.page.locator('.sidebar-workspace__name').click();
      await expect.poll(() => terminalText(third.page)).toContain('orphan-42');
      expect(await third.page.locator('.tab').count()).toBe(1);
      // Closing its tab is what ends it.
      await third.page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
      await third.page.keyboard.press('Meta+W');
      await expect
        .poll(async () => (await client.request('list', {})).map((s) => s.id))
        .toEqual([]);
      await third.quit();
    } finally {
      client.close();
    }
  } finally {
    await endDaemon(home);
  }
});

test('a damaged state.json never ends running sessions: they come back as recovered', async () => {
  const first = await launchWithWorkspace();
  const { home } = first;
  try {
    await runInTerminal(first.page, 'echo kept-$((40+2))');
    await expect.poll(() => terminalText(first.page)).toContain('kept-42');
    const client = await DaemonClient.connect(homeLayout(home).socket);
    const [before] = await client.request('list', {});
    client.close();
    await first.quit();
    writeFileSync(homeLayout(home).stateFile, '{ "version": 1, "workspaces": [ broken');

    const second = await launchApp({ home });
    try {
      const { page } = second;
      await expect(page.locator('.toast').filter({ hasText: 'could not be read' })).toBeVisible();
      await expect(page.locator('.sidebar-workspace__name')).toHaveText(['Recovered sessions']);
      await page.locator('.sidebar-workspace__name').click();
      // The same process, re-attached with its scrollback, not a new shell.
      await expect.poll(() => terminalText(page)).toContain('kept-42');
      const again = await DaemonClient.connect(homeLayout(home).socket);
      const after = await again.request('list', {});
      again.close();
      expect(after.map((s) => [s.id, s.pid, s.status])).toEqual([
        [before?.id, before?.pid, 'running'],
      ]);
    } finally {
      await second.quit();
    }
  } finally {
    await endDaemon(home);
  }
});

test('a folder with a 255-character name stays a workspace across restarts', async () => {
  const home = createHome();
  const folder = join(home, 'f'.repeat(255));
  mkdirSync(folder);
  try {
    const first = await launchApp({ home, args: [folder] });
    await waitForPrompt(first.page);
    await runInTerminal(first.page, 'echo long-$((2+2))');
    await expect.poll(() => terminalText(first.page)).toContain('long-4');
    await first.quit();
    const saved = JSON.parse(readFileSync(homeLayout(home).stateFile, 'utf8')) as {
      workspaces: { name: string; root: string }[];
    };
    expect(saved.workspaces.map((w) => [w.name, w.root])).toEqual([['f'.repeat(200), folder]]);

    const second = await launchApp({ home });
    try {
      await expect(second.page.locator('.sidebar-workspace__name')).toHaveText(['f'.repeat(200)]);
      await expect.poll(() => terminalText(second.page)).toContain('long-4');
    } finally {
      await second.quit();
    }
  } finally {
    await endDaemon(home);
  }
});

/**
 * A daemon of an older app version (another protocol) answers every hello with `reject`, like
 * vtermd does on a mismatch; it ends on SIGTERM, as the real one does.
 */
const OLD_DAEMON = `
const net = require('node:net');
const fs = require('node:fs');
const socket = process.argv[1];
const frame = (message) => {
  const body = Buffer.from(JSON.stringify(message));
  const out = Buffer.alloc(5 + body.length);
  out.writeUInt32BE(1 + body.length, 0);
  out[4] = 1;
  body.copy(out, 5);
  return out;
};
const server = net.createServer((conn) => {
  conn.once('data', () => {
    conn.end(frame({ t: 'reject', reason: 'protocol-mismatch', protocol: 2, pid: process.pid }));
  });
});
server.listen(socket, () => {
  fs.chmodSync(socket, 0o600);
  process.stdout.write('ready\\n');
});
process.on('SIGTERM', () => {
  server.close();
  fs.rmSync(socket, { force: true });
  process.exit(0);
});
`;

test('an older session service is detected and replaced through "Restart Session Service"', async () => {
  const vt = await launchWithWorkspace();
  let old: ReturnType<typeof spawn> | null = null;
  try {
    const { page, app, home } = vt;
    await answerDialogs(app, 0);
    // An older daemon takes the socket over (as after an app update while the old one ran on),
    // and the daemon the app talks to dies — the app has to connect again and meets the old one.
    const socket = homeLayout(home).socket;
    const client = await DaemonClient.connect(socket, { timeoutMs: 15_000 });
    const current = client.daemonPid;
    client.close();
    rmSync(socket);
    mkdirSync(dirname(socket), { recursive: true, mode: 0o700 });
    const fake = spawn(process.execPath, ['-e', OLD_DAEMON, socket], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    old = fake;
    let stderr = '';
    fake.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    await new Promise<void>((resolve, reject) => {
      fake.stdout.once('data', () => {
        resolve();
      });
      fake.once('exit', (code) => {
        reject(new Error(`fake daemon exited (${String(code)}): ${stderr}`));
      });
    });

    process.kill(current, 'SIGKILL');

    // The next session request meets the old daemon: the user is asked, the old one is ended and
    // a current one started; the new terminal works.
    await page.keyboard.press('Meta+T');
    // Reconnecting, asking and replacing the service are several process starts: liveness bounds.
    await expect
      .poll(async () => (await dialogCalls(app)).map((call) => call.message), { timeout: 30_000 })
      .toContain('The running session service is from a different version of vTerminal.');
    await expect.poll(() => old?.exitCode, { timeout: 30_000 }).toBe(0);
    // The new tab's terminal is the visible one (the first tab's stays in the DOM, hidden).
    const visible = page.locator('[data-terminal]:visible');
    const text = (): Promise<string> =>
      visible.locator('.xterm-rows').evaluate((rows) => rows.textContent.replaceAll('\u00a0', ' '));
    await expect.poll(text, { timeout: 15_000 }).toMatch(/[%$#] *$/);
    // Keys typed while a terminal is still (re)attaching are not sent (the screen may already
    // show a prompt from before): wait until the visible terminal is live.
    await expect(page.locator('.terminal-item:visible')).toHaveAttribute('data-phase', 'live', {
      timeout: 30_000,
    });
    await visible.locator('.xterm-helper-textarea').focus();
    await page.keyboard.type('echo fresh-$((2+3))');
    await page.keyboard.press('Enter');
    await expect.poll(text, { timeout: 30_000 }).toContain('fresh-5');
  } finally {
    old?.kill('SIGKILL');
    await vt.dispose();
  }
});
