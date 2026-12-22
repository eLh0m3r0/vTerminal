/**
 * Data-safety regressions of review 1 in the running app: the explorer's selection, filter and
 * undo history belong to one workspace (#20 #33), Undo of a Replace brings the replaced file back
 * (#17), moving a file onto an open file with unsaved changes loses none of them (#19), a
 * replaced preview releases its document (#24), a read-only file is never overwritten (#16), and
 * a partly failing Undo still lets open editors follow what went back (#18).
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication } from '@playwright/test';
import { expect, test } from './helpers/test';
import { answerDialogs, createHome, launchApp, readText } from './helpers/app';
import { editorContent, editorText } from './helpers/editor';
import { launchExplorer, openExplorer, row, writeTree } from './helpers/explorer';

/**
 * Records the size of every `documents.watch` set the renderer sends (open documents, files
 * that are not text yet, watched previews): test-side, by wrapping main's invoke handler.
 */
async function recordWatchSets(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ ipcMain }) => {
    type Handler = (event: unknown, ...args: unknown[]) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const channel = 'vterm:documents:watch';
    const original = handlers.get(channel);
    if (!original) throw new Error(`no handler for ${channel}`);
    const sizes: number[] = [];
    (globalThis as { __vtWatchSizes?: number[] }).__vtWatchSizes = sizes;
    handlers.set(channel, (event, ...args) => {
      sizes.push(Array.isArray(args[0]) ? args[0].length : -1);
      return original(event, ...args);
    });
  });
}

const lastWatchSet = (app: ElectronApplication): Promise<number | undefined> =>
  app.evaluate(() => (globalThis as { __vtWatchSizes?: number[] }).__vtWatchSizes?.at(-1));

/** Contents of the hot-exit backups written so far. */
function backups(home: string): string[] {
  const dir = join(home, 'backups');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).map((name) => readFileSync(join(dir, name), 'utf8'));
}

function workspace(id: string, name: string, root: string, file: string): unknown {
  return {
    id,
    name,
    color: 'blue',
    kind: 'local',
    root,
    tabs: [
      {
        id: `${id}-t`,
        layout: {
          type: 'pane',
          id: `${id}-p`,
          items: [{ id: `${id}-i`, type: 'editor', props: { path: file, preview: false } }],
          activeItemId: `${id}-i`,
        },
        activePaneId: `${id}-p`,
      },
    ],
    activeTabId: `${id}-t`,
    collapsed: false,
  };
}

test('explorer: selection, filter and undo history stay with their workspace', async () => {
  const home = createHome();
  const project = join(home, 'project');
  const sub = join(project, 'sub');
  writeTree(project, { 'sub/alpha.md': 'a', 'sub/beta.md': 'b', 'other.txt': 'o' });
  // Nested roots: the second workspace's tree contains the first one's files.
  const state = {
    version: 1,
    workspaces: [
      workspace('ws1', 'sub', sub, join(sub, 'beta.md')),
      workspace('ws2', 'project', project, join(project, 'other.txt')),
    ],
    activeWorkspaceId: 'ws1',
    leftSidebar: { width: 248, collapsed: false },
    rightSidebar: { width: 280, visible: true },
    window: { bounds: null, maximized: false, fullscreen: false },
    terminalZoom: 0,
  };
  const trash = join(home, 'trash');
  const vt = await launchApp({
    home,
    stateFile: JSON.stringify(state),
    env: { VTERM_TRASH_DIR: trash },
  });
  try {
    const { page } = vt;
    const tree = await openExplorer(page);
    const filter = page.locator('[data-explorer] .explorer-filter__input');
    await row(page, join(sub, 'alpha.md')).click();
    await expect(row(page, join(sub, 'alpha.md'))).toHaveAttribute('aria-selected', 'true');
    await filter.fill('alp');
    await expect(row(page, join(sub, 'beta.md'))).toHaveCount(0);

    // The other workspace: its own (empty) filter, its own selection, its own Undo.
    await page.keyboard.press('Control+2');
    await expect(row(page, join(project, 'other.txt'))).toBeVisible();
    await expect(filter).toHaveValue('');
    await row(page, join(project, 'other.txt')).click();
    await page.keyboard.press('Meta+Backspace');
    await expect(row(page, join(project, 'other.txt'))).toHaveCount(0);
    expect(readdirSync(trash)).toEqual(['other.txt']);

    // Back: the first workspace's selection and filter are as they were; ⌘Z there has
    // nothing to undo (the Move to Trash happened in the other workspace).
    await page.keyboard.press('Control+1');
    await expect(row(page, join(sub, 'alpha.md'))).toHaveAttribute('aria-selected', 'true');
    await expect(filter).toHaveValue('alp');
    await tree.focus();
    await page.keyboard.press('Meta+Z');
    await expect(page.locator('.toast').last()).toContainText('Nothing to undo');
    expect(readdirSync(trash)).toEqual(['other.txt']);
    // ⌘⌫ acts on this workspace's selection only.
    await page.keyboard.press('Meta+Backspace');
    await expect(row(page, join(sub, 'alpha.md'))).toHaveCount(0);
    expect(readdirSync(trash).sort()).toEqual(['alpha.md', 'other.txt']);
    expect(existsSync(join(sub, 'beta.md'))).toBe(true);
  } finally {
    await vt.dispose();
  }
});

test('explorer: Undo of a Replace brings the replaced file back from the Trash', async () => {
  const vt = await launchExplorer({ 'x.txt': 'OLD', 'src/x.txt': 'NEW', 'keep.txt': 'k' });
  try {
    const { page, project, app, trash, tree } = vt;
    await row(page, join(project, 'src')).click();
    await row(page, join(project, 'src', 'x.txt')).click();
    await page.keyboard.press('Meta+C');
    await row(page, join(project, 'keep.txt')).click();
    await answerDialogs(app, 0); // Replace
    await page.keyboard.press('Meta+V');
    await expect.poll(() => readText(join(project, 'x.txt'))).toBe('NEW');
    expect(readdirSync(trash)).toEqual(['x.txt']);
    await tree.focus();
    await page.keyboard.press('Meta+Z');
    await expect.poll(() => readText(join(project, 'x.txt'))).toBe('OLD');
    // The replacement went to the Trash in its place.
    expect(readdirSync(trash)).toEqual(['x copy.txt']);
    expect(readFileSync(join(trash, 'x copy.txt'), 'utf8')).toBe('NEW');
    expect(readFileSync(join(project, 'src', 'x.txt'), 'utf8')).toBe('NEW');
  } finally {
    await vt.dispose();
  }
});

test('explorer: a partly failing Undo still takes open editors along with what went back', async () => {
  const vt = await launchExplorer({ 'a.txt': 'A', 'b.txt': 'B', 'dst/keep.txt': 'k' });
  try {
    const { page, project, app, tree } = vt;
    await row(page, join(project, 'a.txt')).click();
    await row(page, join(project, 'b.txt')).click({ modifiers: ['Meta'] });
    await page.keyboard.press('Meta+X');
    await row(page, join(project, 'dst')).click();
    await page.keyboard.press('Meta+V');
    await expect.poll(() => readText(join(project, 'dst', 'b.txt'))).toBe('B');
    await row(page, join(project, 'dst', 'b.txt')).dblclick();
    await expect(editorContent(page)).toContainText('B');

    // Undo moves b back first, then a — whose old place is taken meanwhile (Skip).
    writeFileSync(join(project, 'a.txt'), 'someone else');
    await answerDialogs(app, 2);
    await tree.focus();
    await page.keyboard.press('Meta+Z');
    await expect(page.locator('.toast').last()).toContainText('Could not undo');
    await expect.poll(() => readText(join(project, 'b.txt'))).toBe('B');

    // The editor of b followed it: saving writes the file where it is now.
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type(' edited');
    await page.keyboard.press('Meta+S');
    await expect.poll(() => readText(join(project, 'b.txt'))).toBe('B edited');
    expect(existsSync(join(project, 'dst', 'b.txt'))).toBe(false);
    expect(readFileSync(join(project, 'dst', 'a.txt'), 'utf8')).toBe('A');
  } finally {
    await vt.dispose();
  }
});

test('editor: moving a file onto an open file with unsaved changes keeps them', async () => {
  const vt = await launchExplorer({ 'note.txt': 'ROOT NOTE', 'src/note.txt': 'FROM SRC' });
  try {
    const { page, project, app, home } = vt;
    await row(page, join(project, 'note.txt')).dblclick();
    await expect(editorContent(page)).toBeVisible();
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowUp');
    await page.keyboard.type('UNSAVED ');
    await expect.poll(() => editorText(page)).toBe('UNSAVED ROOT NOTE');
    await row(page, join(project, 'src')).click();
    await row(page, join(project, 'src', 'note.txt')).click({ modifiers: ['Alt'] });
    await expect(editorContent(page, 1)).toBeVisible();

    // Move src/note.txt up onto note.txt, replacing the file.
    await row(page, join(project, 'src', 'note.txt')).click();
    await page.keyboard.press('Meta+X');
    await row(page, join(project, 'note.txt')).click();
    await answerDialogs(app, 0);
    await page.keyboard.press('Meta+V');
    await expect.poll(() => readText(join(project, 'note.txt'))).toBe('FROM SRC');

    // The unsaved text is still on screen (now in conflict with the replaced file) and its
    // hot-exit backup was not overwritten.
    await expect(page.locator('.item-banner').first()).toContainText('changed on disk');
    for (const index of [0, 1])
      await expect.poll(() => editorText(page, index)).toBe('UNSAVED ROOT NOTE');
    await expect
      .poll(() => backups(home).some((text) => text.includes('UNSAVED ROOT NOTE')))
      .toBe(true);
  } finally {
    await vt.dispose();
  }
});

test('preview: arrowing through 200 files leaves no documents or watchers behind', async () => {
  const files: Record<string, string> = {};
  for (let i = 0; i < 200; i += 1) files[`f${String(i).padStart(3, '0')}.txt`] = `file ${i}`;
  const vt = await launchExplorer(files, { waitForPrompt: false });
  try {
    const { page, project, app, tree } = vt;
    await recordWatchSets(app);
    await row(page, join(project, 'f000.txt')).click();
    await expect(page.locator('.pane-header__title--preview')).toHaveText('f000.txt');
    await expect.poll(() => lastWatchSet(app)).toBe(1);
    await tree.focus();
    for (let i = 1; i < 200; i += 1) {
      await page.keyboard.press('ArrowDown');
      await page.keyboard.press(' ');
    }
    await expect(page.locator('.pane-header__title--preview')).toHaveText('f199.txt');
    await expect(editorContent(page)).toContainText('file 199');
    // Only the file on screen is open and watched.
    await expect.poll(() => lastWatchSet(app)).toBe(1);
    await page.keyboard.press('Meta+W');
    await expect(page.locator('.pane-header__title--preview')).toHaveCount(0);
    await expect.poll(() => lastWatchSet(app)).toBe(0);
  } finally {
    await vt.dispose();
  }
});

test('editor: saving a read-only file refuses and leaves it untouched', async () => {
  const home = createHome();
  writeTree(join(home, 'project'), { 'locked.txt': 'original' });
  chmodSync(join(home, 'project', 'locked.txt'), 0o444);
  const vt = await launchExplorer({}, { home, waitForPrompt: false });
  try {
    const { page, project } = vt;
    await row(page, join(project, 'locked.txt')).dblclick();
    await editorContent(page).click();
    await page.keyboard.type('changed ');
    await page.keyboard.press('Meta+S');
    await expect(page.locator('.toast').last()).toContainText(
      'locked.txt is read-only, so it was not changed. Your edits are still here.',
    );
    expect(readFileSync(join(project, 'locked.txt'), 'utf8')).toBe('original');
    await expect.poll(() => editorText(page)).toContain('changed ');
  } finally {
    chmodSync(join(home, 'project', 'locked.txt'), 0o644);
    await vt.dispose();
  }
});

test('editor: unsaved changes whose workspace is gone are announced and come back with its folder', async () => {
  const home = createHome();
  const project = join(home, 'project');
  writeTree(project, { 'note.txt': 'on disk' });
  const path = join(project, 'note.txt');
  mkdirSync(join(home, 'backups'), { mode: 0o700 });
  writeFileSync(
    join(home, 'backups', `${'a'.repeat(40)}.json`),
    JSON.stringify({
      version: 1,
      key: `local:${path}`,
      workspaceId: 'gone',
      path,
      text: 'unsaved words',
      format: { encoding: 'utf8', bom: false, eol: 'lf' },
      base: 'on disk',
      savedAt: 1,
    }),
  );
  // As after a damaged state.json: no workspace knows the file.
  const vt = await launchApp({ home });
  try {
    const { page, app } = vt;
    const toast = page.locator('.toast', { hasText: 'its workspace is gone' });
    await expect(toast).toContainText(path);
    await app.evaluate(({ dialog }, folder) => {
      (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = () =>
        Promise.resolve({ canceled: false, filePaths: [folder] });
    }, project);
    await toast.getByRole('button', { name: 'Open Folder' }).click();
    await expect.poll(() => editorText(page)).toBe('unsaved words');
    await expect(toast).toHaveCount(0);
    expect(readFileSync(path, 'utf8')).toBe('on disk');
  } finally {
    await vt.dispose();
  }
});
