/**
 * Keys typed while a terminal is still being created, attached, restarted or re-attached must
 * reach its session — every character once, in order, never another terminal. The attach is
 * held up for real: the session service is stopped (SIGSTOP) while the test opens the terminal
 * and types, and continued afterwards.
 *
 * Each typed line is `echo tok-<n>-$((40+2)) | tee -a <file>`: the file must end up holding
 * exactly the expected lines (a lost, doubled or reordered character breaks the command or the
 * number), and only the intended terminal shows the output.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../src/daemon/client';
import {
  launchApp,
  launchWithWorkspace,
  menuCommand,
  readText,
  runInTerminal,
  waitForPrompt,
} from './helpers/app';

const line = (file: string, n: number): string => `echo tok-${n}-$((40+2)) | tee -a ${file}`;
const output = (n: number): string => `tok-${n}-42`;

/** Id of the terminal whose input has the keyboard focus (null when none has). */
const focusedTerminal = (page: Page): Promise<string | null> =>
  page.evaluate(
    () =>
      (document.activeElement?.closest('[data-terminal]') as HTMLElement | null)?.dataset
        .terminal ?? null,
  );

const textOf = (page: Page, id: string): Promise<string> =>
  page.locator(`[data-terminal="${id}"] .xterm-rows`).evaluate((element) =>
    [...element.children]
      .map((row) => row.textContent)
      .join('\n')
      .replaceAll(String.fromCharCode(0xa0), ' '),
  );

/** The pid of the session service of `home` (it names itself `vtermd`, so asked directly). */
async function servicePid(home: string): Promise<number> {
  const client = await DaemonClient.connect(homeLayout(home).socket, { timeoutMs: 10_000 });
  try {
    return client.daemonPid;
  } finally {
    client.close();
  }
}

/** Runs `action` with the session service stopped, so that every attach waits meanwhile. */
async function withServiceStopped(home: string, action: () => Promise<void>): Promise<void> {
  const pids = [await servicePid(home)];
  for (const pid of pids) process.kill(pid, 'SIGSTOP');
  try {
    await action();
    // Long enough that nothing typed above could have waited for a live terminal.
    await new Promise((resolve) => setTimeout(resolve, 500));
  } finally {
    for (const pid of pids) process.kill(pid, 'SIGCONT');
  }
}

/** Types line `n` right away (no wait for a prompt or a focus change). */
async function typeLine(page: Page, file: string, n: number): Promise<void> {
  await page.keyboard.type(line(file, n));
  await page.keyboard.press('Enter');
}

async function expectLines(file: string, lines: number[]): Promise<void> {
  const expected = lines.map((n) => `${output(n)}\n`).join('');
  await expect.poll(() => readText(file), { timeout: 20_000 }).toBe(expected);
  // And nothing more arrives later (a second flush would add lines).
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(readFileSync(file, 'utf8')).toBe(expected);
}

/** The new terminal got the line, the previous one saw nothing of it. */
async function expectIn(page: Page, id: string, n: number, notIn: string | null): Promise<void> {
  await expect.poll(() => textOf(page, id)).toContain(`\n${output(n)}`);
  // (A terminal of a hidden tab is not in the page: it could not have been typed into.)
  if (notIn !== null && (await page.locator(`[data-terminal="${notIn}"]`).count()) > 0)
    expect(await textOf(page, notIn)).not.toContain(`tok-${n}-`);
}

async function newTerminalScenario(key: 'Meta+T' | 'Meta+D', stopped: boolean): Promise<void> {
  const vt = await launchWithWorkspace();
  try {
    const { page, home, project } = vt;
    const file = join(project, 'typed.txt');
    const before = await focusedTerminal(page);
    const act = async (): Promise<void> => {
      await page.keyboard.press(key);
      await typeLine(page, file, 1);
    };
    if (stopped) await withServiceStopped(home, act);
    else await act();
    await expectLines(file, [1]);
    const after = await focusedTerminal(page);
    expect(after).not.toBeNull();
    expect(after).not.toBe(before);
    await expectIn(page, after as string, 1, before);
  } finally {
    await vt.dispose();
  }
}

for (const stopped of [false, true]) {
  const how = stopped ? 'while the session service is held up' : 'at full speed';
  test(`typing right after ⌘T reaches the new tab ${how}`, async () => {
    await newTerminalScenario('Meta+T', stopped);
  });
  test(`typing right after ⌘D reaches the new split ${how}`, async () => {
    await newTerminalScenario('Meta+D', stopped);
  });
}

test('typing right after View › Reload Window reaches the re-attaching terminal', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page, home, project } = vt;
    const file = join(project, 'typed.txt');
    const id = (await focusedTerminal(page)) as string;
    // Marks the page before the reload: typing must wait for the new one (keys typed into the
    // old page while it is being replaced are gone with it — that is the reload, not the app).
    await page.evaluate(() => {
      (globalThis as { vtOldPage?: boolean }).vtOldPage = true;
    });
    const newPageTerminal = async (): Promise<string | null> => {
      const old = await page.evaluate(
        () => (globalThis as { vtOldPage?: boolean }).vtOldPage === true,
      );
      return old ? null : focusedTerminal(page);
    };
    await withServiceStopped(home, async () => {
      await menuCommand(app, 'view.reloadWindow');
      // As soon as the new page's terminal has the keyboard (it cannot attach meanwhile).
      await expect.poll(() => newPageTerminal().catch(() => null), { timeout: 20_000 }).toBe(id);
      await typeLine(page, file, 1);
      await typeLine(page, file, 2);
    });
    await expectLines(file, [1, 2]);
    await expectIn(page, id, 2, null);
  } finally {
    await vt.dispose();
  }
});

test('keys typed while the session service died never reach the shell that replaces it', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page, project, home } = vt;
    const file = join(project, 'typed.txt');
    const id = (await focusedTerminal(page)) as string;
    // The session service dies (crash); the user goes on typing — say, the password asked for by
    // `sudo` in the old shell. The terminal comes back as a new shell: none of it may run there.
    // The terminal's re-attach is held test-side (main's `sessions:open` handler waits for a
    // gate), so it is provably not live while the keys are typed — no race with how fast the new
    // service restores the session.
    await app.evaluate(({ ipcMain }) => {
      type Handler = (event: unknown, ...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const channel = 'vterm:sessions:open';
      const original = handlers.get(channel);
      if (!original) throw new Error(`no handler for ${channel}`);
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      (globalThis as { __vtReleaseOpen?: () => void }).__vtReleaseOpen = release;
      handlers.set(channel, async (event, ...args) => {
        await gate;
        return original(event, ...args);
      });
    });
    process.kill(await servicePid(home), 'SIGKILL');
    // The window learns of the loss: the terminal is attaching (and stays so, held at the gate).
    await expect(page.locator('.terminal-item[data-phase="attaching"]')).toHaveCount(1, {
      timeout: 20_000,
    });
    try {
      await page.keyboard.insertText(line(file, 1));
      await page.keyboard.press('Enter');
      await new Promise((resolve) => setTimeout(resolve, 500));
      await expect(page.locator('.terminal-item[data-phase="attaching"]')).toHaveCount(1);
    } finally {
      await app.evaluate(() => {
        (globalThis as { __vtReleaseOpen?: () => void }).__vtReleaseOpen?.();
      });
    }
    await expect(page.locator('[data-input-dropped]')).toBeVisible({ timeout: 20_000 });
    const dropped = Number(
      await page.locator('[data-input-dropped]').getAttribute('data-input-dropped'),
    );
    expect(dropped).toBeGreaterThan(0);
    expect(dropped).toBeLessThanOrEqual(line(file, 1).length + 1);
    await expect(page.locator('[data-input-dropped]')).toContainText('were not sent');
    await waitForPrompt(page);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(readText(file)).toBeNull();
    // The next key goes to the new shell, and the note goes with it.
    await typeLine(page, file, 2);
    await expectLines(file, [2]);
    await expect(page.locator('[data-input-dropped]')).toHaveCount(0);
    await expectIn(page, id, 2, null);
  } finally {
    await vt.dispose();
  }
});

test('typing right after Restart reaches the new process, once and in order', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page, home, project } = vt;
    const file = join(project, 'typed.txt');
    const id = (await focusedTerminal(vt.page)) as string;
    await runInTerminal(page, 'exit 3');
    await expect(page.locator('.exit-overlay')).toBeVisible();
    await withServiceStopped(home, async () => {
      await menuCommand(app, 'terminal.restart');
      await typeLine(page, file, 1);
      await typeLine(page, file, 2);
    });
    await expectLines(file, [1, 2]);
    await expectIn(page, id, 2, null);
  } finally {
    await vt.dispose();
  }
});

test('typing right after a relaunch, and into a tab not shown before, reaches each terminal', async () => {
  const vt = await launchWithWorkspace();
  const { home, project } = vt;
  const file1 = join(project, 'first.txt');
  const file2 = join(project, 'second.txt');
  let second: { quit: () => Promise<void> } | null = null;
  try {
    await vt.page.keyboard.press('Meta+T');
    await waitForPrompt(vt.page);
    // Back on the first tab: the second one is not shown when the app comes back.
    await vt.page.locator('.tab').nth(0).click();
    await vt.quit();

    const pids = [await servicePid(home)];
    for (const pid of pids) process.kill(pid, 'SIGSTOP');
    // The service continues on its own after a while, whatever happens to the test meanwhile.
    const resume = setTimeout(() => {
      for (const pid of pids) process.kill(pid, 'SIGCONT');
    }, 4000);
    try {
      const app = await launchApp({ home, args: [project] });
      second = app;
      const { page } = app;
      await expect.poll(() => focusedTerminal(page)).not.toBeNull();
      const first = (await focusedTerminal(page)) as string;
      await typeLine(page, file1, 1);
      await page.locator('.tab').nth(1).click();
      await typeLine(page, file2, 2);
      clearTimeout(resume);
      for (const pid of pids) process.kill(pid, 'SIGCONT');
      await expectLines(file1, [1]);
      await expectLines(file2, [2]);
      const other = (await focusedTerminal(page)) as string;
      expect(other).not.toBe(first);
      await expectIn(page, other, 2, null);
    } finally {
      clearTimeout(resume);
      for (const pid of pids) {
        try {
          process.kill(pid, 'SIGCONT');
        } catch {
          // already gone
        }
      }
    }
  } finally {
    await second?.quit();
    await vt.dispose();
  }
});

test('a paste over the limit while a terminal attaches is not sent, says so, and typing works after', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { app, page, project } = vt;
    const file = join(project, 'typed.txt');
    const marker = join(project, 'pasted.txt');
    await app.evaluate(({ ipcMain }) => {
      type Handler = (event: unknown, ...args: unknown[]) => unknown;
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
        ._invokeHandlers;
      const channel = 'vterm:sessions:open';
      const original = handlers.get(channel);
      if (!original) throw new Error(`no handler for ${channel}`);
      let release = (): void => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      (globalThis as { __vtReleaseOpen?: () => void }).__vtReleaseOpen = release;
      handlers.set(channel, async (event, ...args) => {
        await gate;
        return original(event, ...args);
      });
    });
    await page.keyboard.press('Meta+T');
    await expect(page.locator('.terminal-item[data-phase="attaching"]')).toHaveCount(1, {
      timeout: 20_000,
    });
    const payload = `touch ${marker}; : ${'a'.repeat(1024 * 1024 + 4096)}`;
    try {
      await page.keyboard.insertText(payload);
      // (No Enter: any further input would clear the note.)

      await expect(page.locator('[data-input-dropped]')).toBeVisible();
    } finally {
      await app.evaluate(() => {
        (globalThis as { __vtReleaseOpen?: () => void }).__vtReleaseOpen?.();
      });
    }
    await waitForPrompt(page);
    await expect(page.locator('[data-input-dropped]')).toContainText('were not sent');
    const dropped = Number(
      await page.locator('[data-input-dropped]').getAttribute('data-input-dropped'),
    );
    expect(dropped).toBeGreaterThan(1024 * 1024 - 1);
    expect(dropped).toBeLessThanOrEqual(payload.length + 1);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(readText(marker)).toBeNull();
    // Normal typing works afterwards (and takes the note away).
    await typeLine(page, file, 1);
    await expectLines(file, [1]);
    expect(readText(marker)).toBeNull();
    await expect(page.locator('[data-input-dropped]')).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('input typed into a terminal whose session exited is not sent, says so, and Enter restarts it', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    const marker = join(project, 'after-exit.txt');
    await runInTerminal(page, 'exit 3');
    await expect(page.locator('.exit-overlay')).toBeVisible();
    // (The text-input element keeps the keyboard focus behind the overlay.)
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    await page.keyboard.insertText(`touch ${marker}`);
    // As implemented: dropped, counted, noted — the count is that of the last chunk typed
    // (each chunk takes the previous note away), so one paste gives the whole length.
    await expect(page.locator('[data-input-dropped]')).toContainText('were not sent');
    await expect(page.locator('[data-input-dropped]')).toHaveAttribute(
      'data-input-dropped',
      String(`touch ${marker}`.length),
    );
    // Enter is the Restart shortcut of an exited terminal (command terminal.restart, shown on
    // the overlay): it starts a new shell, and what was typed before it was never run.
    await page.keyboard.press('Enter');
    await expect(page.locator('.exit-overlay')).toHaveCount(0);
    await waitForPrompt(page);
    expect(readText(marker)).toBeNull();
    await runInTerminal(page, `touch ${marker}`);
    await expect.poll(() => readText(marker)).not.toBeNull();
    await expect(page.locator('[data-input-dropped]')).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});
