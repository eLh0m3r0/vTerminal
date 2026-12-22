/**
 * E2E harness: launches the built app (or the packaged one) with a private temporary
 * VTERM_HOME, its own daemon and a controlled zsh configuration, and cleans everything up
 * afterwards — including verifying that no daemon or shell process survives.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import {
  _electron as electron,
  expect,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../../src/daemon/client';

export const repoRoot = resolve(__dirname, '../../..');

export interface LaunchOptions {
  /** Reuse an existing temp home (relaunch scenarios). */
  readonly home?: string;
  readonly settings?: Record<string, unknown>;
  /** Raw state.json content written before launch. */
  readonly stateFile?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly args?: readonly string[];
  /** Path of a packaged app executable instead of the dev build. */
  readonly executablePath?: string;
}

export interface VtApp {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly home: string;
  /** ZDOTDIR used by the test shells (inside the temp home). */
  readonly zdotdir: string;
  /** Quits the app (sessions keep running in the daemon). */
  quit(): Promise<void>;
  /** Quits, ends the daemon and every session, verifies no process survives, deletes the home. */
  dispose(): Promise<void>;
}

const DEFAULT_SETTINGS = {
  // Stable text for selectors regardless of the machine's language; Czech is tested explicitly.
  language: 'en',
  'terminal.shell': '/bin/zsh',
  // The DOM renderer exposes terminal text to the test; WebGL is covered by its own test.
  'terminal.gpuAcceleration': 'off',
  'sessions.confirmCloseRunning': false,
};

/**
 * Tag of this Playwright run (set once in playwright.config.ts, inherited by the workers), so the
 * stray-daemon check only ever touches homes of this run — never those of a parallel run.
 */
const RUN_TAG = process.env.VTE_RUN ?? 'x';

/**
 * Homes and apps of the running test that were not ended yet. A test that fails or times out
 * never reaches its own `finally`; the `cleanup` fixture (helpers/test.ts) ends what is left here
 * after every test, so no daemon, shell or app outlives it.
 */
const openHomes = new Set<string>();
const runningApps = new Set<ElectronApplication>();
/**
 * Every home created during the current test, ended or not: an app still running after a test
 * ended its daemon (a failure before the app quit) starts a new one for the same home.
 */
const testHomes = new Set<string>();

export function createHome(): string {
  // Short path: unix socket paths are limited to 104 bytes.
  const home = realpathSync(mkdtempSync(`/tmp/vte-${RUN_TAG}-`));
  openHomes.add(home);
  testHomes.add(home);
  mkdirSync(join(home, 'zdotdir'));
  writeFileSync(
    join(home, 'zdotdir', '.zshrc'),
    [
      "PS1='%~ %# '",
      'unsetopt PROMPT_SP',
      `HISTFILE=${join(home, 'zdotdir', '.zsh_history')}`,
      '',
    ].join('\n'),
  );
  return home;
}

function launchEnv(
  home: string,
  extra: Readonly<Record<string, string>> | undefined,
): Record<string, string> {
  // VTERM_E2E_HIDDEN=1 (from the runner's environment) keeps every window invisible.
  const keep = ['PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'TMPDIR', 'LANG', 'VTERM_E2E_HIDDEN'];
  const env: Record<string, string> = {};
  for (const name of keep) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  // VTERM_E2E arms the app's test seams (src/main/testSeams.ts; unpackaged builds only).
  // The usage indicator reads Claude Code / Codex logs: never the real ones in tests.
  return {
    ...env,
    VTERM_HOME: home,
    ZDOTDIR: join(home, 'zdotdir'),
    VTERM_E2E: '1',
    CLAUDE_CONFIG_DIR: join(home, 'no-claude'),
    CODEX_HOME: join(home, 'no-codex'),
    ...extra,
  };
}

export async function launchApp(options: LaunchOptions = {}): Promise<VtApp> {
  const home = options.home ?? createHome();
  if (!existsSync(join(home, 'settings.json')) || options.settings) {
    writeFileSync(
      join(home, 'settings.json'),
      JSON.stringify({ version: 1, ...DEFAULT_SETTINGS, ...options.settings }, null, 2),
    );
  }
  if (options.stateFile !== undefined) writeFileSync(join(home, 'state.json'), options.stateFile);
  const app = await electron.launch({
    ...(options.executablePath ? { executablePath: options.executablePath } : {}),
    args: options.executablePath ? [...(options.args ?? [])] : [repoRoot, ...(options.args ?? [])],
    cwd: repoRoot,
    env: launchEnv(home, options.env),
  });
  runningApps.add(app);
  let page: Page;
  try {
    page = await app.firstWindow();
    await page.waitForLoadState('domcontentloaded');
  } catch (error) {
    await app.close().catch(() => undefined);
    await endDaemon(home).catch(() => undefined);
    throw error;
  }
  await installTestClipboard(app);
  await recordNativeDrags(app);
  // Booted: the shell renders only after settings, state, language and keyboard are installed,
  // so shortcuts pressed from here on reach the app. Generous: apps start in parallel.
  try {
    await expect(page.locator('.app')).toBeVisible({ timeout: 30_000 });
  } catch (error) {
    await app.close().catch(() => undefined);
    await endDaemon(home).catch(() => undefined);
    throw error;
  }
  let quitted = false;
  const quit = async (): Promise<void> => {
    if (quitted) return;
    quitted = true;
    await closeApp(app);
  };
  return {
    app,
    page,
    home,
    zdotdir: join(home, 'zdotdir'),
    quit,
    dispose: async () => {
      try {
        await quit();
      } finally {
        await endDaemon(home);
      }
    },
  };
}

/**
 * Replaces Electron's clipboard in the app under test with an in-memory one: tests run in
 * parallel and must neither see each other's clipboard nor touch the user's real one. Same API
 * (async `read`/`write` of ClipboardItems, `readText`/`writeText`, `has`, `clear`).
 */
async function installTestClipboard(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ clipboard, ClipboardItem }) => {
    let items: Electron.ClipboardItem[] = [];
    const fake = clipboard as unknown as Record<string, unknown>;
    fake.read = () => Promise.resolve([...items]);
    fake.write = (next: Electron.ClipboardItem[]) => {
      items = [...next];
      return Promise.resolve();
    };
    fake.writeText = (text: string) => {
      items = [new ClipboardItem({ 'text/plain': text })];
      return Promise.resolve();
    };
    fake.readText = async () => {
      const item = items.find((candidate) => candidate.types.includes('text/plain'));
      if (!item) return '';
      const blob = await item.getType('text/plain');
      return blob.text();
    };
    fake.has = (type: string) =>
      Promise.resolve(items.some((candidate) => candidate.types.includes(type)));
    fake.clear = () => {
      items = [];
    };
  });
}

/**
 * Replaces webContents.startDrag in main with a recorder: a real OS drag session would block the
 * app until a mouse-up that never comes. Installed for every launched app.
 */
export async function recordNativeDrags(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }) => {
    const calls: unknown[] = [];
    (globalThis as { __vtDrags?: unknown[] }).__vtDrags = calls;
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    if (!contents) throw new Error('no window');
    (contents as unknown as { startDrag: (item: unknown) => void }).startDrag = (item) => {
      const { file, files, icon } = item as {
        file: string;
        files?: string[];
        icon: { isEmpty: () => boolean };
      };
      calls.push({ file, files, iconEmpty: icon.isEmpty() });
    };
  });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Quits an app under test; one that does not quit in time is killed (never left running). */
async function closeApp(app: ElectronApplication): Promise<void> {
  try {
    const closed = app.close().then(() => true);
    const late = new Promise<false>((resolve) => setTimeout(() => resolve(false), 30_000));
    if (!(await Promise.race([closed, late]))) app.process().kill('SIGKILL');
  } finally {
    runningApps.delete(app);
  }
}

/** Daemons started for `home`, found by their command line (also when the socket is gone). */
export function daemonPidsOf(home: string): number[] {
  const output = execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  return output.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(.*)$/.exec(line);
    if (!match?.[2]?.includes(` --home ${home} `)) return [];
    return [Number(match[1])];
  });
}

/**
 * Ends the test's daemon and all its sessions, asserts that none of them survived and deletes
 * the temporary home. Whatever goes wrong on the way (an unresponsive daemon on a loaded
 * machine, a socket a test removed), no daemon of this home is left running.
 */
export async function endDaemon(home: string): Promise<void> {
  try {
    let client: DaemonClient | null = null;
    try {
      client = await DaemonClient.connect(homeLayout(home).socket, { timeoutMs: 10_000 });
    } catch {
      // No daemon answers on the socket (none runs, or it is gone): see `finally`.
    }
    if (client) {
      const daemonPid = client.daemonPid;
      const sessionPids = (await client.request('list', {})).flatMap((session) =>
        session.pid ? [session.pid] : [],
      );
      await client.request('shutdown', { endSessions: true }).catch(() => undefined);
      client.close();
      await expect
        .poll(() => [daemonPid, ...sessionPids].filter(isAlive), { timeout: 30_000 })
        .toEqual([]);
    }
  } finally {
    const left = daemonPidsOf(home);
    for (const pid of left) process.kill(pid, 'SIGKILL');
    const deadline = Date.now() + 10_000;
    while (left.some(isAlive) && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 50));
    openHomes.delete(home);
    // Nothing of this test writes there any more (app closed, daemon and shells gone).
    rmSync(home, { recursive: true, force: true });
  }
}

/**
 * After every test (helpers/test.ts): quits apps and ends daemons the test left behind because
 * it failed or timed out before its own cleanup. Returns what it had to clean up.
 */
export async function cleanUpAfterTest(): Promise<{ apps: number; homes: number }> {
  const apps = [...runningApps];
  for (const app of apps) await closeApp(app).catch(() => undefined);
  // After the apps are gone nothing can start a daemon any more.
  const homes = [...testHomes].filter(
    (home) => openHomes.has(home) || daemonPidsOf(home).length > 0,
  );
  testHomes.clear();
  for (const home of homes) await endDaemon(home).catch(() => undefined);
  return { apps: apps.length, homes: homes.length };
}

/** Text currently shown by the terminal of the given pane index (DOM renderer). */
export async function terminalText(page: Page, index = 0): Promise<string> {
  const rows = page.locator('[data-terminal] .xterm-rows').nth(index);
  const text = await rows.evaluate((element) =>
    [...element.children].map((row) => row.textContent).join('\n'),
  );
  // xterm's DOM renderer uses no-break spaces for blank cells.
  return text.replaceAll(String.fromCharCode(0xa0), ' ');
}

export async function waitForPrompt(page: Page, index = 0): Promise<void> {
  await expect.poll(() => terminalText(page, index), { timeout: 15_000 }).toMatch(/[%$#] *$/m);
}

/**
 * ⌘-clicks the terminal text at `column` (0-based cell) of the last row containing `rowText`.
 * Links are found asynchronously on hover (path links ask main whether the file exists), so it
 * waits until xterm shows the link cursor instead of sleeping.
 */
export async function metaClickTerminalText(
  page: Page,
  rowText: string | RegExp,
  column: number,
): Promise<void> {
  const row = page.locator('[data-terminal] .xterm-rows > div', { hasText: rowText }).last();
  const box = await row.boundingBox();
  if (!box) throw new Error('row not visible');
  const cell =
    box.width /
    (await page
      .locator('[data-terminal] .xterm-rows > div')
      .first()
      .evaluate((element) => element.textContent.length));
  const x = box.x + cell * (column + 0.5);
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.keyboard.down('Meta');
  try {
    await page.mouse.move(x + 1, y);
    await expect(page.locator('[data-terminal] .xterm-screen.xterm-cursor-pointer')).toHaveCount(1);
    await page.mouse.click(x + 1, y);
  } finally {
    await page.keyboard.up('Meta');
  }
}

/** Focuses a terminal and types a command line followed by Enter. */
export async function runInTerminal(page: Page, command: string, index = 0): Promise<void> {
  await page.locator('[data-terminal] .xterm-helper-textarea').nth(index).focus();
  await page.keyboard.type(command);
  await page.keyboard.press('Enter');
}

/**
 * Daemons whose socket lives in a test home (used by the global teardown). Matched by socket
 * path: `lsof` reports the executable name (Electron / vTerminal), not the process title.
 */
export function strayTestDaemons(): { pid: number; home: string }[] {
  let output: string;
  try {
    output = execFileSync('/usr/sbin/lsof', ['-U', '-F', 'pn'], { encoding: 'utf8' });
  } catch (error) {
    output = (error as { stdout?: string }).stdout ?? '';
  }
  const found = new Map<number, string>();
  let pid = 0;
  for (const line of output.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    const match = /^n(?:\/private)?(\/tmp\/vte-[^/]+)\/run\/vtermd\.sock$/.exec(line);
    if (match?.[1]?.startsWith(`/tmp/vte-${RUN_TAG}-`)) found.set(pid, match[1]);
  }
  return [...found].map(([daemon, home]) => ({ pid: daemon, home }));
}

/** Launches with a project folder passed on the command line (opened as a workspace). */
export async function launchWithWorkspace(
  options: LaunchOptions & { readonly waitForPrompt?: boolean } = {},
): Promise<VtApp & { readonly project: string }> {
  const home = options.home ?? createHome();
  const project = join(home, 'project');
  mkdirSync(project, { recursive: true });
  const vt = await launchApp({
    ...options,
    home,
    settings: options.settings ?? {},
    args: [...(options.args ?? []), project],
  });
  if (options.waitForPrompt ?? true) {
    try {
      await waitForPrompt(vt.page);
    } catch (error) {
      // The test never gets the app to dispose of: end it here so no daemon or shell survives.
      await vt.dispose().catch(() => undefined);
      throw error;
    }
  }
  return { ...vt, project };
}

/**
 * Native context menus and message boxes cannot be clicked by Playwright. These test-side
 * monkeypatches (applied in the main process of the app under test, never shipped) answer them.
 */
/**
 * Answers the next native context menu with the item `itemId`, reached the way a user can: only
 * through items macOS shows as submenus (`type: 'submenu'`), not any item that merely carries
 * one (getMenuItemById would find those too and hide a submenu that never opens).
 */
export async function answerNextMenu(app: ElectronApplication, itemId: string): Promise<void> {
  await app.evaluate(({ Menu }, id) => {
    const proto = Menu.prototype as unknown as {
      popup: (options?: { callback?: () => void }) => void;
    };
    proto.popup = function popup(this: Electron.Menu, options?: { callback?: () => void }): void {
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | null => {
        for (const item of items) {
          if (item.id === id) return item;
          const nested = item.type === 'submenu' && item.submenu ? find(item.submenu.items) : null;
          if (nested) return nested;
        }
        return null;
      };
      find(this.items)?.click();
      options?.callback?.();
    };
  }, itemId);
}

export async function answerDialogs(app: ElectronApplication, response: number): Promise<void> {
  await app.evaluate(({ dialog }, value) => {
    const calls: unknown[] = [];
    (globalThis as { __vtDialogCalls?: unknown[] }).__vtDialogCalls = calls;
    const fake = (...args: unknown[]): Promise<{ response: number; checkboxChecked: boolean }> => {
      calls.push(args[args.length - 1]);
      return Promise.resolve({ response: value, checkboxChecked: false });
    };
    (dialog as unknown as { showMessageBox: typeof fake }).showMessageBox = fake;
  }, response);
}

export async function dialogCalls(
  app: ElectronApplication,
): Promise<{ message?: string; detail?: string }[]> {
  return app.evaluate(
    () =>
      ((globalThis as { __vtDialogCalls?: unknown[] }).__vtDialogCalls ?? []) as {
        message?: string;
      }[],
  );
}

/** Sends a renderer command the way the native menu does. */
export async function menuCommand(app: ElectronApplication, commandId: string): Promise<void> {
  await app.evaluate(({ Menu }, id) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(id);
    if (!item) throw new Error(`no menu item ${id}`);
    (item.click as () => void)();
  }, commandId);
}

export const paneCount = (page: Page): Promise<number> => page.locator('.pane').count();

/**
 * A file's text, or null while it does not exist — for `expect.poll` on files the app is still
 * writing (a replaced file is briefly missing; a throwing poll callback would end the poll).
 */
export function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

/** Runs a command from the palette by (the start of) its name. */
export async function runFromPalette(page: Page, query: string): Promise<void> {
  await page.keyboard.press('Shift+Meta+P');
  const input = page.locator('.palette input');
  await expect(input).toBeFocused();
  await input.fill(query);
  await expect(page.locator('.palette__option').first()).toContainText(query);
  await page.keyboard.press('Enter');
}
