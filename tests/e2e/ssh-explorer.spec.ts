/**
 * The explorer, editor, search and quick open on an SSH workspace, end to end against the
 * throw-away sshd (VTERM_SSH_CONFIG, never ~/.ssh). The "remote" root is a local temp folder
 * served by that sshd, so every remote change is verified on disk.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import {
  answerDialogs,
  createHome,
  dialogCalls,
  terminalText,
  type VtApp,
  readText,
} from './helpers/app';
import { dragFiles, dropEffect, nativeDrags, row, stageFiles } from './helpers/explorer';
import {
  addSshWorkspace,
  captureNextMenu,
  expectNoSshProcesses,
  lastMenuIds,
  launchWithSsh,
} from './helpers/ssh';
import { startSshd, type TestSshd } from './helpers/sshd';

const PNG_1X1 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

let sshd: TestSshd;
let homes: string[] = [];

test.beforeEach(async () => {
  homes = [];
  sshd = await startSshd();
});

test.afterEach(async () => {
  await sshd.stop();
  for (const home of homes) await expectNoSshProcesses(home);
});

async function launchRemote(files: Readonly<Record<string, string | null>>): Promise<VtApp> {
  for (const [relative, content] of Object.entries(files)) {
    const path = join(sshd.remoteRoot, relative);
    if (content === null) mkdirSync(path, { recursive: true });
    else {
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, content);
    }
  }
  const vt = await launchWithSsh(sshd);
  homes.push(vt.home);
  await addSshWorkspace(vt.page, 'vt-test', sshd.remoteRoot);
  await expect.poll(() => terminalText(vt.page), { timeout: 15_000 }).toContain('remote:');
  if (!(await vt.page.locator('.right-sidebar').isVisible()))
    await vt.page.keyboard.press('Alt+Meta+B');
  await expect(vt.page.locator('[data-ssh-gate="connected"] .explorer-tree')).toBeVisible();
  return vt;
}

/** Answers the next native folder picker with `folder`. */
async function answerFolderPicker(app: ElectronApplication, folder: string): Promise<void> {
  await app.evaluate(({ dialog }, path) => {
    (dialog as unknown as { showOpenDialog: unknown }).showOpenDialog = () =>
      Promise.resolve({ canceled: false, filePaths: [path] });
  }, folder);
}

/** Starts an in-app drag of a remote row (remote rows drag inside the app only). */
async function startRowDrag(page: Page, path: string): Promise<void> {
  const transfer = await page.evaluateHandle(() => new DataTransfer());
  await row(page, path).dispatchEvent('dragstart', { dataTransfer: transfer });
}

test('remote explorer: tree, create, rename, upload with conflicts, delete confirms, download, remote paths', async () => {
  const vt = await launchRemote({ 'src/main.c': 'int main;\n', 'notes.txt': 'notes\n' });
  try {
    const { page, app, home } = vt;
    const root = sshd.remoteRoot;
    await expect(page.locator('.ssh-gate__note')).toContainText('do not update live');
    // The note can be dismissed for good (per workspace, it is persisted with the workspace).
    await page.locator('.ssh-gate__note').getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.locator('.ssh-gate__note')).toHaveCount(0);
    await expect(row(page, join(root, 'src'))).toBeVisible();
    await expect(row(page, join(root, 'notes.txt'))).toBeVisible();

    // Unsupported actions are hidden; Download is offered instead of native drag-out.
    await captureNextMenu(app, null);
    await row(page, join(root, 'notes.txt')).click({ button: 'right' });
    await expect.poll(() => lastMenuIds(app)).toContain('download');
    const ids = await lastMenuIds(app);
    expect(ids).not.toContain('reveal');
    expect(ids).not.toContain('openDefault');
    expect(ids).toContain('delete');

    // New folder, inline.
    await row(page, join(root, 'src')).click();
    await page.keyboard.press('Shift+Meta+N');
    await page.keyboard.type('lib');
    await page.keyboard.press('Enter');
    await expect(row(page, join(root, 'src', 'lib'))).toBeVisible();
    expect(existsSync(join(root, 'src', 'lib'))).toBe(true);

    // Rename (↩) keeps the extension selected out.
    await row(page, join(root, 'notes.txt')).click();
    await page.keyboard.press('Enter');
    await page.keyboard.type('todo');
    await page.keyboard.press('Enter');
    await expect(row(page, join(root, 'todo.txt'))).toBeVisible();
    expect(readFileSync(join(root, 'todo.txt'), 'utf8')).toBe('notes\n');

    // Upload: a file dropped from Finder onto a folder is copied to the remote host.
    const local = join(home, 'upload.txt');
    writeFileSync(local, 'from finder\n');
    await stageFiles(page, [local]);
    await dragFiles(page, row(page, join(root, 'src')));
    await expect(row(page, join(root, 'src', 'upload.txt'))).toBeVisible();
    expect(readFileSync(join(root, 'src', 'upload.txt'), 'utf8')).toBe('from finder\n');
    await expect(page.locator('.toast').last()).toContainText('Uploaded “upload.txt”.');
    // The same name again asks; "Keep Both" (button 1) uploads a copy next to it.
    await answerDialogs(app, 1);
    writeFileSync(local, 'second\n');
    await dragFiles(page, row(page, join(root, 'src')));
    await expect(row(page, join(root, 'src', 'upload copy.txt'))).toBeVisible();
    expect(readFileSync(join(root, 'src', 'upload copy.txt'), 'utf8')).toBe('second\n');
    const conflict = (await dialogCalls(app)).at(-1);
    expect(conflict?.message).toBe('“upload.txt” already exists in “src”.');
    expect(conflict?.detail).toContain('permanently deletes');

    // Delete is permanent remotely: always confirmed; Cancel (1) keeps the file.
    await answerDialogs(app, 1);
    await row(page, join(root, 'todo.txt')).click();
    await page.keyboard.press('Meta+Backspace');
    await expect.poll(async () => (await dialogCalls(app)).length).toBe(1);
    expect((await dialogCalls(app))[0]?.message).toBe('Permanently delete “todo.txt”?');
    expect(existsSync(join(root, 'todo.txt'))).toBe(true);
    await answerDialogs(app, 0);
    await page.keyboard.press('Meta+Backspace');
    await expect(row(page, join(root, 'todo.txt'))).toHaveCount(0);
    expect(existsSync(join(root, 'todo.txt'))).toBe(false);
    await expect(page.locator('.toast').last()).toContainText('Deleted “todo.txt”.');

    // Download… copies into a local folder picked in a native sheet.
    const downloads = join(home, 'downloads');
    mkdirSync(downloads);
    await answerFolderPicker(app, downloads);
    await captureNextMenu(app, 'download');
    await row(page, join(root, 'src')).click({ button: 'right' });
    // Files appear while the download runs: check them once it reported completion.
    await expect(page.locator('.toast').last()).toContainText('Downloaded “src” to “downloads”.');
    expect(readFileSync(join(downloads, 'src', 'main.c'), 'utf8')).toBe('int main;\n');
    expect(readFileSync(join(downloads, 'src', 'upload.txt'), 'utf8')).toBe('from finder\n');

    // A remote entry dragged onto the workspace's terminal inserts its *remote* path.
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    await page.keyboard.type('printf "<%s>\\n" ');
    await startRowDrag(page, join(root, 'src', 'main.c'));
    await dragFiles(page, page.locator('.pane').first(), { drop: false });
    await expect(page.locator('.drop-zone__label')).toHaveText('Insert path');
    await dragFiles(page, page.locator('.pane').first());
    await page.keyboard.press('Enter');
    await expect.poll(() => terminalText(page)).toContain(`<${join(root, 'src', 'main.c')}>`);
    // …and never became a native (Finder) drag.
    expect(await nativeDrags(app)).toEqual([]);

    // Changes made on the server appear on Refresh (no remote watcher).
    writeFileSync(join(root, 'outside.txt'), '');
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(row(page, join(root, 'outside.txt'))).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('remote git decorations, editor save and external changes, search and quick open', async () => {
  const vt = await launchRemote({
    'app.ts': 'const needle = 1;\n',
    'docs/guide.md': '# Guide\n\n![dot](dot.png)\n',
  });
  writeFileSync(join(sshd.remoteRoot, 'docs', 'dot.png'), Buffer.from(PNG_1X1, 'base64'));
  try {
    const { page } = vt;
    const root = sshd.remoteRoot;
    execFileSync('git', ['init', '-q'], { cwd: root });
    execFileSync('git', ['add', '.'], { cwd: root });
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'x'], {
      cwd: root,
    });
    // Git status runs on the remote host; Refresh re-reads it.
    writeFileSync(join(root, 'app.ts'), 'const needle = 2;\n');
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(row(page, join(root, 'app.ts')).locator('.explorer-row__git')).toHaveText('M');
    await expect(page.locator('.status-bar .git-badge')).toBeVisible();

    // Open (double click), edit, save: written on the server.
    await row(page, join(root, 'app.ts')).dblclick();
    const editor = page.locator('.cm-content').first();
    await expect(editor).toContainText('const needle = 2;');
    await editor.click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('// edited remotely\n');
    await page.keyboard.press('Meta+S');
    await expect
      .poll(() => readText(join(root, 'app.ts')))
      .toBe('const needle = 2;\n// edited remotely\n');

    // Changed on the server while the buffer is clean: reloaded when the window regains focus.
    writeFileSync(join(root, 'app.ts'), 'const needle = 3;\n');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(editor).toContainText('const needle = 3;');

    // Search and quick open run rg on the server (fallbacks to grep/find when it is missing
    // are covered by tests/integration/ssh/remoteSearch.test.ts).
    await page.keyboard.press('Shift+Meta+F');
    await page.getByPlaceholder('Search').fill('needle');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-search-counts]')).toContainText('1 result');
    await expect(page.locator('[data-search-notice="grep"]')).toHaveCount(0);
    await page.locator('.search-view mark', { hasText: 'needle' }).first().click();
    await expect(page.locator('.cm-activeLine').first()).toContainText('const needle = 3;');

    // Quick open lists remote files.
    await page.keyboard.press('Meta+P');
    const quickOpen = page.getByPlaceholder('Go to a file, tab or workspace (add :line to jump)');
    await expect(quickOpen).toBeFocused();
    await expect(page.locator('.palette__footer')).not.toContainText('find');
    await page.keyboard.type('guide');
    await expect(page.locator('.quick-open__name').first()).toHaveText('guide.md');
    await page.keyboard.press('Enter');
    await expect(page.locator('.pane-header').getByText('guide.md')).toBeVisible();

    // Markdown preview of the remote file, with its remote image (vterm-file via the SSH host).
    await page.keyboard.press('Shift+Meta+V');
    const preview = page.locator('.markdown').last();
    await expect(preview.locator('h1')).toHaveText('Guide');
    await expect
      .poll(() => preview.locator('img').evaluate((img) => (img as HTMLImageElement).naturalWidth))
      .toBe(1);
  } finally {
    await vt.dispose();
  }
});

test('uploads show progress and can be cancelled; no half-uploaded file stays behind', async () => {
  const vt = await launchRemote({ 'keep.txt': '' });
  try {
    const { page, home } = vt;
    const local = join(home, 'many');
    mkdirSync(local);
    const big = 'x'.repeat(64 * 1024);
    const paths: string[] = [];
    for (let i = 0; i < 1500; i += 1) {
      paths.push(join(local, `f${String(i).padStart(4, '0')}.bin`));
      writeFileSync(paths[i] ?? '', big);
    }
    await stageFiles(page, paths);
    await dragFiles(page, page.locator('.explorer-tree'), { at: { x: 0.5, y: 0.9 } });
    const job = page.locator('.explorer-job');
    await expect(job).toContainText(/Uploading \d+ of 1500…/);
    await expect(job.getByRole('progressbar')).toBeVisible();
    await job.getByRole('button', { name: 'Cancel' }).click();
    await expect(job).toHaveCount(0);
    await expect(page.locator('.toast', { hasText: 'Cancelled' })).toBeVisible();
    // Items finished before the cancel stay (like Finder); the one in flight is removed.
    const uploaded = readdirSync(sshd.remoteRoot).filter((name) => name.endsWith('.bin'));
    expect(uploaded.length).toBeLessThan(1500);
    for (const name of uploaded) expect(statSync(join(sshd.remoteRoot, name)).size).toBe(64 * 1024);
  } finally {
    await vt.dispose();
  }
});

test('a Replace on the remote host is permanent: its toast offers no Undo and ⌘Z has nothing to undo', async () => {
  const vt = await launchRemote({ 'src/report.txt': 'remote original\n' });
  try {
    const { page, app, home } = vt;
    const target = join(sshd.remoteRoot, 'src', 'report.txt');
    const local = join(home, 'report.txt');
    writeFileSync(local, 'uploaded\n');
    await stageFiles(page, [local]);
    await answerDialogs(app, 0); // Replace
    await dragFiles(page, row(page, join(sshd.remoteRoot, 'src')));
    await expect.poll(() => readText(target)).toBe('uploaded\n');
    expect((await dialogCalls(app)).at(-1)?.detail).toContain('permanently deletes');
    const toast = page.locator('.toast').last();
    await expect(toast).toContainText('Uploaded “report.txt”.');
    await expect(toast.getByRole('button', { name: 'Undo' })).toHaveCount(0);
    // The undo history holds nothing for it: ⌘Z in the explorer says so and changes nothing.
    await page.locator('.explorer-tree').focus();
    await page.keyboard.press('Meta+Z');
    await expect(page.locator('.toast').last()).toContainText('Nothing to undo.');
    expect(readText(target)).toBe('uploaded\n');
  } finally {
    await vt.dispose();
  }
});

test('an upload never moves: with ⌘ held it is still presented and done as a copy', async () => {
  const vt = await launchRemote({ 'src/keep.txt': '' });
  try {
    const { page, home } = vt;
    const src = row(page, join(sshd.remoteRoot, 'src'));
    const local = join(home, 'notes.md');
    writeFileSync(local, 'local original\n');
    await stageFiles(page, [local]);
    // Hovering with ⌘: an upload, with the copy cursor and no "⌘ to move" hint.
    await dragFiles(page, src, { metaKey: true, drop: false });
    await expect(page.locator('.explorer-dropbar')).toHaveText('Upload to “src”');
    expect(await dropEffect(page, src, { metaKey: true })).toBe('copy');
    expect(await dropEffect(page, src)).toBe('copy');
    await dragFiles(page, src, { metaKey: true });
    await expect(page.locator('.toast').last()).toContainText('Uploaded “notes.md”.');
    expect(readText(join(sshd.remoteRoot, 'src', 'notes.md'))).toBe('local original\n');
    // The local original stays where it was.
    expect(readText(local)).toBe('local original\n');
  } finally {
    await vt.dispose();
  }
});

test('a Replace interrupted before the app stopped is repaired on the next connection, with a notice', async () => {
  // What a connection lost between the two renames of a folder Replace leaves (A6): the original
  // in its backup, nothing at its name — and the journal entry written before the first rename.
  const root = sshd.remoteRoot;
  const backup = join(root, '.docs.0a1b2c3d.vterm-old');
  mkdirSync(backup, { recursive: true });
  writeFileSync(join(backup, 'guide.md'), '# original\n');
  const home = createHome();
  const print = { type: 'directory', size: 0, mtimeMs: 0, children: '0'.repeat(64) };
  writeFileSync(
    join(home, 'replace-journal.json'),
    JSON.stringify({
      version: 1,
      entries: [
        {
          id: 'e2e',
          host: 'ssh:vt-test',
          target: join(root, 'docs'),
          backup,
          incoming: join(root, '.docs.deadbeef.vterm-tmp'),
          original: print,
          replacement: print,
        },
      ],
    }),
  );
  const vt = await launchWithSsh(sshd, { home });
  homes.push(vt.home);
  try {
    const { page } = vt;
    await addSshWorkspace(page, 'vt-test', root);
    if (!(await page.locator('.right-sidebar').isVisible()))
      await page.keyboard.press('Alt+Meta+B');
    await expect(page.locator('.toast', { hasText: 'was interrupted' })).toContainText(
      'Replacing “docs” on vt-test was interrupted. The original was put back.',
    );
    await expect(row(page, join(root, 'docs'))).toBeVisible();
    expect(readText(join(root, 'docs', 'guide.md'))).toBe('# original\n');
    expect(existsSync(backup)).toBe(false);
    expect(JSON.parse(readText(join(home, 'replace-journal.json')) ?? '{}')).toEqual({
      version: 1,
      entries: [],
    });
  } finally {
    await vt.dispose();
  }
});
