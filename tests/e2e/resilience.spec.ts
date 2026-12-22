/**
 * Review round 2: a failing part of the window stays contained (M14) — a chunk that cannot load
 * or a component that throws shows a notice with Try Again in its region while everything else
 * keeps working, and View › Reload Window brings the window back with its terminals still
 * running (round 3, N21: overlays fail visibly and are retried; a reload with running transfers
 * asks first) — tabs do not move to a workspace on another machine (M7), and the no-room hint acts
 * on the item that shows the file (Low, open.ts:124).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import {
  createHome,
  launchApp,
  launchWithWorkspace,
  menuCommand,
  repoRoot,
  runInTerminal,
  terminalText,
} from './helpers/app';
import { launchExplorer, row, writeTree } from './helpers/explorer';

type ChunkMode = 'fail' | 'throw' | 'serve';

/**
 * Serves the built renderer test-side (replacing the app:// handler) so one chunk can be made to
 * fail to load or to export a component that throws when rendered.
 */
async function interceptChunk(
  app: ElectronApplication,
  prefix: string,
  thrower = `export const ExplorerView = () => { throw new Error('injected failure'); };`,
): Promise<void> {
  await app.evaluate(
    ({ protocol }, { dir, chunk, injected }) => {
      const state = globalThis as { __vtChunkMode?: string };
      state.__vtChunkMode = 'serve';
      protocol.unhandle('app');
      protocol.handle('app', async (request) => {
        const path = new URL(request.url).pathname;
        const name = path.slice(path.lastIndexOf('/') + 1);
        const ours = name.startsWith(chunk) && name.endsWith('.js');
        if (ours && state.__vtChunkMode === 'fail') return new Response(null, { status: 404 });
        if (ours && state.__vtChunkMode === 'throw')
          return new Response(injected, {
            headers: { 'Content-Type': 'text/javascript', 'Cache-Control': 'no-store' },
          });
        // Read directly: the app's session blocks file: URLs (as it should).
        const fs = process.getBuiltinModule('node:fs/promises');
        const body = await fs.readFile(dir + (path === '/' ? '/index.html' : path));
        const type = path.endsWith('.js')
          ? 'text/javascript'
          : path.endsWith('.css')
            ? 'text/css'
            : path.endsWith('.html') || path === '/'
              ? 'text/html'
              : 'application/octet-stream';
        return new Response(body, {
          headers: { 'Content-Type': type, 'Cache-Control': 'no-store' },
        });
      });
    },
    { dir: join(repoRoot, 'out', 'renderer'), chunk: prefix, injected: thrower },
  );
}

/** Switches what the chunk does; the HTTP cache is emptied so a reload asks the handler again. */
async function chunkMode(app: ElectronApplication, mode: ChunkMode): Promise<void> {
  await app.evaluate(async ({ session }, next) => {
    (globalThis as { __vtChunkMode?: string }).__vtChunkMode = next;
    await session.defaultSession.clearCache();
  }, mode);
}

test('a failing part of the window is contained, retried, and Reload Window keeps terminals', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    await runInTerminal(page, 'echo before-reload-$((6*7))');
    await expect.poll(() => terminalText(page)).toContain('before-reload-42');
    await interceptChunk(app, 'ExplorerView-');

    // The explorer's chunk cannot be loaded (a fresh window: nothing is cached): its region says
    // so, the rest keeps working.
    await chunkMode(app, 'fail');
    await reloadWindow(app, page);
    await expect(page.locator('.app [data-terminal]')).toBeVisible({ timeout: 20_000 });
    if (!(await page.locator('.right-sidebar').isVisible()))
      await page.keyboard.press('Alt+Meta+B');
    const failed = page.locator('.right-sidebar [data-region-failed]');
    await expect(failed).toContainText('This part of the window could not be shown.');
    await expect(page.locator('.app [data-terminal]')).toBeVisible();
    await runInTerminal(page, 'echo still-$((40+2))');
    await expect.poll(() => terminalText(page)).toContain('still-42');

    // Try Again loads the chunk again.
    await chunkMode(app, 'serve');
    await failed.getByRole('button', { name: 'Try Again' }).click();
    await expect(page.locator('.right-sidebar .explorer-tree')).toBeVisible();

    // A component that throws while rendering is contained the same way.
    await chunkMode(app, 'throw');
    await reloadWindow(app, page);
    await expect(failed).toBeVisible({ timeout: 20_000 });
    await expect(page.locator('.app [data-terminal]')).toBeVisible();

    // View › Reload Window (also in the packaged app) brings it back; the session survived
    // every reload.
    await chunkMode(app, 'serve');
    await reloadWindow(app, page);
    await expect(page.locator('.right-sidebar .explorer-tree')).toBeVisible({ timeout: 20_000 });
    await expect.poll(() => terminalText(page), { timeout: 15_000 }).toContain('before-reload-42');
    await expect.poll(() => terminalText(page)).toContain('still-42');
  } finally {
    await vt.dispose();
  }
});

/**
 * View › Reload Window and wait for the NEW page: the menu command returns before the old page is
 * gone, so "a terminal is visible" alone can still be the old page — a key pressed then is lost
 * with it (this happened under load).
 */
async function reloadWindow(app: ElectronApplication, page: Page): Promise<void> {
  await page.evaluate(() => {
    (globalThis as { vtOldPage?: boolean }).vtOldPage = true;
  });
  await menuCommand(app, 'view.reloadWindow');
  await expect
    .poll(
      () =>
        page
          .evaluate(() => (globalThis as { vtOldPage?: boolean }).vtOldPage === true)
          .catch(() => true),
      { timeout: 20_000 },
    )
    .toBe(false);
  await expect(page.locator('.app [data-terminal]')).toBeVisible({ timeout: 20_000 });
}

test('a throwing overlay shows a notice, closes, and is tried again when reopened (round 3, N21)', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    await interceptChunk(
      app,
      'QuickOpen-',
      `export default function QuickOpen() { throw new Error('injected failure'); }`,
    );
    await chunkMode(app, 'throw');
    await reloadWindow(app, page);
    // ⌘P: not nothing, but a notice with Try Again and Close.
    await page.keyboard.press('Meta+P');
    const failed = page.locator('[data-region-failed="quick open"]');
    await expect(failed).toContainText('This part of the window could not be shown.');
    await expect(failed.getByRole('button', { name: 'Try Again' })).toBeVisible();
    await failed.getByRole('button', { name: 'Close' }).click();
    await expect(failed).toHaveCount(0);
    // Opening it again tries again (still failing here) — never silently disabled.
    await page.keyboard.press('Meta+P');
    await expect(failed).toBeVisible();
    await failed.getByRole('button', { name: 'Close' }).click();
    // The rest keeps working: the command palette opens.
    await page.keyboard.press('Shift+Meta+P');
    await expect(page.locator('[data-region-failed]')).toHaveCount(0);
    await page.keyboard.press('Escape');
    // With the real code back, quick open works.
    await chunkMode(app, 'serve');
    await reloadWindow(app, page);
    await page.keyboard.press('Meta+P');
    await expect(page.getByRole('combobox', { name: 'Quick open' })).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

interface TransferDialogs {
  /** The answer to the question about running transfers: 0 stops them, 1 keeps them. */
  readonly answer: (value: number) => Promise<void>;
  readonly messages: () => Promise<string[]>;
  /** Answers the conflict sheet that stayed open with "Replace". */
  readonly replaceLate: () => Promise<void>;
}

/** The conflict sheet of a paste stays open: the transfer keeps running until it is stopped. */
async function holdTransfer(app: ElectronApplication): Promise<TransferDialogs> {
  await app.evaluate(({ dialog }) => {
    const state = globalThis as {
      __vtDialogCalls?: unknown[];
      __vtStopAnswer?: number;
      __vtConflict?: (answer: { response: number; checkboxChecked: boolean }) => void;
    };
    state.__vtDialogCalls = [];
    (
      dialog as unknown as { showMessageBox: (...args: unknown[]) => Promise<unknown> }
    ).showMessageBox = (...args: unknown[]) => {
      const options = args[args.length - 1] as { message?: string };
      state.__vtDialogCalls?.push(options);
      if (options.message?.includes('already exists'))
        return new Promise((resolve) => {
          state.__vtConflict = resolve;
        });
      return Promise.resolve({ response: state.__vtStopAnswer ?? 1, checkboxChecked: false });
    };
  });
  return {
    answer: (value) =>
      app.evaluate((_electron, answer) => {
        (globalThis as { __vtStopAnswer?: number }).__vtStopAnswer = answer;
      }, value),
    messages: () =>
      app.evaluate(() =>
        ((globalThis as { __vtDialogCalls?: { message?: string }[] }).__vtDialogCalls ?? []).map(
          (call) => call.message ?? '',
        ),
      ),
    replaceLate: () =>
      app.evaluate(() => {
        (
          globalThis as {
            __vtConflict?: (answer: { response: number; checkboxChecked: boolean }) => void;
          }
        ).__vtConflict?.({ response: 0, checkboxChecked: false });
      }),
  };
}

test('Reload Window with a transfer running asks first; stopping it leaves nothing half-done (round 3, N21)', async () => {
  const vt = await launchExplorer({ 'a.txt': 'new', 'sub/a.txt': 'old' });
  try {
    const { app, page, project } = vt;
    const { answer, messages, replaceLate } = await holdTransfer(app);
    await row(page, join(project, 'a.txt')).click();
    await page.keyboard.press('Meta+C');
    await row(page, join(project, 'sub')).click();
    await page.keyboard.press('Meta+V');
    await expect.poll(messages).toEqual([expect.stringContaining('already exists')]);

    // Keep transferring: no reload.
    await page.evaluate(() => {
      (window as { __vtMarker?: number }).__vtMarker = 1;
    });
    await answer(1);
    await menuCommand(app, 'view.reloadWindow');
    await expect.poll(messages).toContain('1 file transfer is still running.');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => (window as { __vtMarker?: number }).__vtMarker)).toBe(1);

    // Stop and Reload: the page reloads and the transfer is stopped — even a late "Replace"
    // changes nothing.
    await answer(0);
    await menuCommand(app, 'view.reloadWindow');
    // (While the page navigates, evaluating in it fails: that counts as "not yet".)
    await expect
      .poll(() =>
        page.evaluate(() => (window as { __vtMarker?: number }).__vtMarker).catch(() => 1),
      )
      .toBeUndefined();
    await expect(page.locator('.app [data-terminal]')).toBeVisible({ timeout: 20_000 });
    await replaceLate();
    await page.waitForTimeout(500);
    expect(readFileSync(join(project, 'sub', 'a.txt'), 'utf8')).toBe('old');
    expect(readdirSync(join(project, 'sub'))).toEqual(['a.txt']);
  } finally {
    await vt.dispose();
  }
});

test('quitting with a transfer running asks like Reload Window does', async () => {
  const vt = await launchExplorer({ 'a.txt': 'new', 'sub/a.txt': 'old' });
  try {
    const { app, page, project } = vt;
    const { answer, messages } = await holdTransfer(app);
    await row(page, join(project, 'a.txt')).click();
    await page.keyboard.press('Meta+C');
    await row(page, join(project, 'sub')).click();
    await page.keyboard.press('Meta+V');
    await expect.poll(messages).toEqual([expect.stringContaining('already exists')]);
    const quit = (): Promise<void> =>
      app.evaluate(({ app: electronApp }) => {
        setImmediate(() => {
          electronApp.quit();
        });
      });

    // Keep transferring: the app stays.
    await answer(1);
    await quit();
    await expect.poll(messages).toContain('1 file transfer is still running.');
    await page.waitForTimeout(500);
    await expect(row(page, join(project, 'sub'))).toBeVisible();

    // Stop and Quit: it ends, and the interrupted transfer left nothing behind.
    await answer(0);
    const closed = app.waitForEvent('close', { timeout: 20_000 });
    await quit();
    await closed;
    expect(readFileSync(join(project, 'sub', 'a.txt'), 'utf8')).toBe('old');
    expect(readdirSync(join(project, 'sub'))).toEqual(['a.txt']);
    expect(readFileSync(join(project, 'a.txt'), 'utf8')).toBe('new');
  } finally {
    await vt.dispose();
  }
});

test('a tab does not move to a workspace on another machine, and says why', async () => {
  const home = createHome();
  const editorTab = (id: string, path: string): unknown => ({
    id: `${id}-t`,
    layout: {
      type: 'pane',
      id: `${id}-p`,
      items: [{ id: `${id}-i`, type: 'editor', props: { path, preview: false } }],
      activeItemId: `${id}-i`,
    },
    activePaneId: `${id}-p`,
  });
  const state = {
    version: 1,
    workspaces: [
      {
        id: 'local',
        name: 'here',
        color: 'blue',
        kind: 'local',
        root: home,
        tabs: [editorTab('l1', join(home, 'a.txt')), editorTab('l2', join(home, 'b.txt'))],
        activeTabId: 'l1-t',
        collapsed: false,
      },
      {
        id: 'remote',
        name: 'there',
        color: 'green',
        kind: 'ssh',
        root: '/srv/app',
        sshHost: 'example',
        tabs: [editorTab('r1', '/srv/app/x')],
        activeTabId: 'r1-t',
        collapsed: false,
      },
    ],
    activeWorkspaceId: 'local',
    leftSidebar: { width: 248, collapsed: false },
    rightSidebar: { width: 280, visible: false },
    window: { bounds: null, maximized: false, fullscreen: false },
    terminalZoom: 0,
  };
  const vt = await launchApp({ home, stateFile: JSON.stringify(state) });
  try {
    const { page } = vt;
    const local = page.locator('.sidebar-workspace').nth(0);
    const remote = page.locator('.sidebar-workspace').nth(1);
    await expect(local.locator('.sidebar-tab')).toHaveCount(2);
    await local.locator('.sidebar-tab').first().dragTo(remote.locator('.sidebar-workspace__row'));
    await expect(page.locator('.toast').last()).toContainText(
      'This tab can’t move to “there”: that workspace is on another machine',
    );
    await expect(local.locator('.sidebar-tab')).toHaveCount(2);
    await expect(remote.locator('.sidebar-tab')).toHaveCount(1);
    // And the other way round.
    await remote.locator('.sidebar-tab').first().dragTo(local.locator('.sidebar-workspace__row'));
    await expect(local.locator('.sidebar-tab')).toHaveCount(2);
    await expect(remote.locator('.sidebar-tab')).toHaveCount(1);
  } finally {
    await vt.dispose();
  }
});

test('"Open to the Side" from the no-room hint moves the preview that was replaced', async () => {
  const home = createHome();
  const project = join(home, 'project');
  writeTree(project, { 'a.txt': 'A', 'b.txt': 'B' });
  // A terminal pane that also holds an (inactive) preview: the next preview replaces it.
  const state = {
    version: 1,
    workspaces: [
      {
        id: 'ws',
        name: 'project',
        color: 'blue',
        kind: 'local',
        root: project,
        tabs: [
          {
            id: 't',
            layout: {
              type: 'pane',
              id: 'p',
              items: [
                { id: 'term', type: 'terminal', props: { sessionId: 'hint-term', cwd: project } },
                {
                  id: 'prev',
                  type: 'editor',
                  props: { path: join(project, 'a.txt'), preview: true },
                },
              ],
              activeItemId: 'term',
            },
            activePaneId: 'p',
          },
        ],
        activeTabId: 't',
        collapsed: false,
      },
    ],
    activeWorkspaceId: 'ws',
    leftSidebar: { width: 248, collapsed: false },
    rightSidebar: { width: 280, visible: true },
    window: { bounds: null, maximized: false, fullscreen: false },
    terminalZoom: 0,
  };
  const vt = await launchApp({
    home,
    stateFile: JSON.stringify(state),
    settings: { 'workbench.minSplitWidth': 1200 },
  });
  try {
    const { page } = vt;
    await row(page, join(project, 'b.txt')).click();
    const hint = page.locator('.toast', { hasText: 'no room to open this beside the terminal' });
    await hint.getByRole('button', { name: 'Open to the Side' }).click();
    await expect.poll(() => page.locator('.pane').count()).toBe(2);
    await expect(page.locator('.pane').nth(1)).toContainText('b.txt');
  } finally {
    await vt.dispose();
  }
});
