/**
 * Drag and drop — the explorer's flagship. OS drag sessions cannot be automated, so every case
 * is driven with real DOM drag events carrying real file-backed File objects (see
 * helpers/explorer.ts); drags started in the tree are recorded where main would hand them to
 * macOS (webContents.startDrag).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication } from '@playwright/test';
import { expect, test } from './helpers/test';
import { paneCount, terminalText } from './helpers/app';
import { dragFiles, launchExplorer, nativeDrags, row, stageFiles } from './helpers/explorer';
import { detachImage } from '../unit/main/helpers/volume';

const FILES = {
  'a.txt': 'A',
  'b.txt': 'B',
  'my file (1).txt': 'spaces',
  'src/main.ts': 'main',
  'src/lib/util.ts': 'util',
  'docs/guide.md': '# guide',
};

/** Answers the next conflict sheets with `response`, ticking "apply to all" when asked. */
async function answerConflicts(
  app: ElectronApplication,
  response: number,
  all: boolean,
): Promise<void> {
  await app.evaluate(
    ({ dialog }, { value, checked }) => {
      const calls: unknown[] = [];
      (globalThis as { __vtDialogCalls?: unknown[] }).__vtDialogCalls = calls;
      (
        dialog as unknown as { showMessageBox: (...args: unknown[]) => Promise<unknown> }
      ).showMessageBox = (...args: unknown[]) => {
        calls.push(args[args.length - 1]);
        return Promise.resolve({ response: value, checkboxChecked: checked });
      };
    },
    { value: response, checked: all },
  );
}

test('dnd inside the tree: move, ⌥ copy, feedback, invalid targets, auto-expand, undo', async () => {
  const vt = await launchExplorer(FILES, { waitForPrompt: false });
  try {
    const { page, project, app } = vt;
    const src = row(page, join(project, 'src'));
    const a = row(page, join(project, 'a.txt'));

    // Hover feedback: target folder highlighted, hint names the operation and the ⌥ modifier.
    await stageFiles(page, [join(project, 'a.txt')]);
    await dragFiles(page, src, { dragStartFrom: a, drop: false });
    await expect(src).toHaveClass(/explorer-row--drop-target/);
    await expect(a).toHaveClass(/explorer-row--faded/);
    await expect(page.locator('.explorer-dropbar')).toContainText('Move “a.txt” to “src”');
    await expect(page.locator('.explorer-dropbar')).toContainText('⌥ to copy');
    // The same drag left to itself (Esc / dropped elsewhere) clears all feedback.
    await expect(page.locator('.explorer-dropbar')).toHaveCount(0);
    await expect(src).not.toHaveClass(/explorer-row--drop-target/);
    expect(existsSync(join(project, 'a.txt'))).toBe(true);

    // The drag out is a native file drag of exactly the dragged file.
    expect((await nativeDrags(app)).at(-1)).toEqual({
      file: join(project, 'a.txt'),
      files: [join(project, 'a.txt')],
      iconEmpty: false,
    });

    // Drop: moved into src, selected, with an Undo toast.
    await dragFiles(page, src, { dragStartFrom: a });
    await expect(row(page, join(project, 'src', 'a.txt'))).toBeVisible();
    expect(existsSync(join(project, 'a.txt'))).toBe(false);
    await expect(page.locator('.toast').last()).toContainText('Moved “a.txt”.');
    await page.locator('.toast').last().getByRole('button', { name: 'Undo' }).click();
    await expect(row(page, join(project, 'a.txt'))).toBeVisible();
    expect(existsSync(join(project, 'src', 'a.txt'))).toBe(false);

    // ⌥ copies; the hint says so.
    await dragFiles(page, src, {
      dragStartFrom: row(page, join(project, 'b.txt')),
      altKey: true,
      drop: false,
    });
    await expect(page.locator('.explorer-dropbar')).toContainText('Copy “b.txt” to “src”');
    await stageFiles(page, [join(project, 'b.txt')]);
    await dragFiles(page, src, { dragStartFrom: row(page, join(project, 'b.txt')), altKey: true });
    await expect(row(page, join(project, 'src', 'b.txt'))).toBeVisible();
    expect(readFileSync(join(project, 'b.txt'), 'utf8')).toBe('B');

    // Dropping on a file row hands the drop to its folder.
    await stageFiles(page, [join(project, 'a.txt')]);
    await dragFiles(page, row(page, join(project, 'src', 'main.ts')), { dragStartFrom: a });
    await expect(row(page, join(project, 'src', 'a.txt'))).toBeVisible();

    // A folder cannot go into itself: refused visibly, nothing happens.
    await src.click(); // collapse src… then reopen so lib is visible
    if ((await src.getAttribute('aria-expanded')) !== 'true') await src.click();
    const lib = row(page, join(project, 'src', 'lib'));
    await dragFiles(page, lib, { dragStartFrom: src, drop: false });
    await expect(lib).toHaveClass(/explorer-row--drop-invalid/);
    await expect(page.locator('.explorer-dropbar')).toContainText('can’t be moved into itself');
    await dragFiles(page, lib, { dragStartFrom: src });
    expect(existsSync(join(project, 'src', 'lib', 'src'))).toBe(false);
    expect(existsSync(join(project, 'src', 'main.ts'))).toBe(true);

    // Hovering a closed folder opens it.
    const docs = row(page, join(project, 'docs'));
    await expect(docs).toHaveAttribute('aria-expanded', 'false');
    await stageFiles(page, [join(project, 'b.txt')]);
    await dragFiles(page, docs, {
      dragStartFrom: row(page, join(project, 'b.txt')),
      hoverMs: 900,
      drop: false,
    });
    await expect(docs).toHaveAttribute('aria-expanded', 'true');
    await expect(row(page, join(project, 'docs', 'guide.md'))).toBeVisible();

    // Multi-selection moves together (into the root = blank space below the rows).
    await row(page, join(project, 'src', 'a.txt')).click();
    await row(page, join(project, 'src', 'main.ts')).click({ modifiers: ['Meta'] });
    await dragFiles(page, vt.tree, {
      dragStartFrom: row(page, join(project, 'src', 'a.txt')),
      at: { x: 0.5, y: 0.6 },
      drop: false,
    });
    await expect(vt.tree).toHaveClass(/explorer-tree--drop-target/);
    await expect(page.locator('.explorer-dropbar')).toContainText('Move 2 items to “project”');
    await dragFiles(page, vt.tree, {
      dragStartFrom: row(page, join(project, 'src', 'a.txt')),
      at: { x: 0.5, y: 0.6 },
    });
    await expect.poll(() => readdirSync(join(project, 'src')).sort()).toEqual(['b.txt', 'lib']);
    expect(readdirSync(project)).toEqual(expect.arrayContaining(['a.txt', 'main.ts']));
    expect((await nativeDrags(app)).at(-1)?.files).toEqual([
      join(project, 'src', 'a.txt'),
      join(project, 'src', 'main.ts'),
    ]);
  } finally {
    await vt.dispose();
  }
});

test('dnd from Finder: copy into folders and the root, ⌘ moves, conflicts with apply-to-all', async () => {
  const vt = await launchExplorer(FILES, { waitForPrompt: false });
  try {
    const { page, project, app, home } = vt;
    const one = join(home, 'one.txt');
    const two = join(home, 'two.txt');
    writeFileSync(one, '1');
    writeFileSync(two, '2');
    const src = row(page, join(project, 'src'));

    await stageFiles(page, [one, two]);
    await dragFiles(page, src, { drop: false });
    await expect(src).toHaveClass(/explorer-row--drop-target/);
    await expect(page.locator('.explorer-dropbar')).toContainText('Copy to “src”');
    await expect(page.locator('.explorer-dropbar')).toContainText('⌘ to move');
    await dragFiles(page, src);
    await expect(row(page, join(project, 'src', 'two.txt'))).toBeVisible();
    expect(readFileSync(join(project, 'src', 'one.txt'), 'utf8')).toBe('1');
    expect(existsSync(one)).toBe(true); // copied, not moved

    // Blank space = the workspace root.
    await dragFiles(page, vt.tree, { at: { x: 0.5, y: 0.6 } });
    await expect(row(page, join(project, 'one.txt'))).toBeVisible();

    // Conflicts: "Keep Both" with "apply to all" asks once for both files.
    await answerConflicts(app, 1, true);
    await dragFiles(page, src);
    await expect(row(page, join(project, 'src', 'two copy.txt'))).toBeVisible();
    await expect(row(page, join(project, 'src', 'one copy.txt'))).toBeVisible();
    const calls = await app.evaluate(
      () =>
        (globalThis as { __vtDialogCalls?: { message: string; checkboxLabel?: string }[] })
          .__vtDialogCalls ?? [],
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      message: '“one.txt” already exists in “src”.',
      checkboxLabel: 'Apply to all remaining conflicts',
    });

    // ⌘ moves from Finder.
    const three = join(home, 'three.txt');
    writeFileSync(three, '3');
    await stageFiles(page, [three]);
    await dragFiles(page, row(page, join(project, 'docs')), { metaKey: true });
    await expect.poll(() => existsSync(join(project, 'docs', 'three.txt'))).toBe(true);
    expect(existsSync(three)).toBe(false);
  } finally {
    await vt.dispose();
  }
});

test('dnd into terminals and panes: escaped paths, drop zones, open files and folders', async () => {
  const vt = await launchExplorer(FILES);
  try {
    const { page, project, home } = vt;
    const terminalPane = page.locator('.pane').first();

    // Explorer → terminal centre: the shell-escaped path is typed at the prompt.
    const spaced = join(project, 'my file (1).txt');
    await stageFiles(page, [spaced]);
    await dragFiles(page, terminalPane, { dragStartFrom: row(page, spaced), drop: false });
    await expect(page.locator('.drop-zone__label')).toHaveText('Insert path');
    await dragFiles(page, terminalPane, { dragStartFrom: row(page, spaced) });
    // The long temp path may wrap the line: compare without line breaks.
    await expect
      .poll(async () => (await terminalText(page)).replaceAll('\n', ''))
      .toContain('my\\ file\\ \\(1\\).txt');

    // Finder → terminal works the same.
    const external = join(home, "it's.txt");
    writeFileSync(external, '');
    await stageFiles(page, [external]);
    await dragFiles(page, terminalPane);
    await expect.poll(() => terminalText(page)).toContain("it\\'s.txt");
    // The inserted text really is what the shell sees as one argument.
    await page.keyboard.press('Control+U');
    await page.keyboard.type('printf "<%s>\\n" ');
    await dragFiles(page, terminalPane);
    await page.keyboard.press('Enter');
    await expect.poll(() => terminalText(page)).toContain(`<${external}>`);

    // Explorer → right edge of a pane: split and open the file there.
    await stageFiles(page, [join(project, 'a.txt')]);
    await dragFiles(page, terminalPane, {
      dragStartFrom: row(page, join(project, 'a.txt')),
      at: { x: 0.95, y: 0.5 },
      drop: false,
    });
    await expect(page.locator('.drop-zone__label')).toHaveText('Split right');
    await dragFiles(page, terminalPane, {
      dragStartFrom: row(page, join(project, 'a.txt')),
      at: { x: 0.95, y: 0.5 },
    });
    await expect.poll(() => paneCount(page)).toBe(2);
    await expect(page.locator('.pane').nth(1).locator('.pane-header')).toContainText('a.txt');

    // A folder dropped on the bottom edge opens a terminal in it.
    await dragFiles(page, page.locator('.pane').nth(1), {
      dragStartFrom: row(page, join(project, 'docs')),
      at: { x: 0.5, y: 0.97 },
    });
    await expect.poll(() => paneCount(page)).toBe(3);
    await expect.poll(() => terminalText(page, 1)).toMatch(/docs %/);
    // Dropping on the centre of an editor pane opens the file in that pane's stack.
    await stageFiles(page, [join(project, 'b.txt')]);
    await dragFiles(page, page.locator('.pane').nth(1), {
      dragStartFrom: row(page, join(project, 'b.txt')),
      drop: false,
    });
    await expect(page.locator('.drop-zone__label')).toHaveText('Open here');
  } finally {
    await vt.dispose();
  }
});

test('dnd inside the tree across volumes copies like Finder (⌘ moves)', async () => {
  const vt = await launchExplorer({ 'a.txt': 'A', 'b.txt': 'B' }, { waitForPrompt: false });
  // A tiny APFS image mounted inside the project: a folder on another volume.
  const image = join(vt.home, 'vol.dmg');
  const mount = join(vt.project, 'vol');
  execFileSync('/usr/bin/hdiutil', [
    'create',
    '-size',
    '8m',
    '-fs',
    'APFS',
    '-volname',
    'vtv',
    '-quiet',
    image,
  ]);
  mkdirSync(mount);
  execFileSync('/usr/bin/hdiutil', ['attach', image, '-nobrowse', '-mountpoint', mount, '-quiet']);
  try {
    const { page, project } = vt;
    await page.getByRole('button', { name: 'Refresh' }).click();
    const vol = row(page, mount);
    await expect(vol).toBeVisible();
    // The volume's own listing tells its device: open it once.
    await vol.click();
    await page.keyboard.press('ArrowRight');
    const a = row(page, join(project, 'a.txt'));
    await stageFiles(page, [join(project, 'a.txt')]);
    await dragFiles(page, vol, { dragStartFrom: a, drop: false });
    await expect(page.locator('.explorer-dropbar')).toContainText('Copy “a.txt” to “vol”');
    await expect(page.locator('.explorer-dropbar')).toContainText('⌘ to move');
    await dragFiles(page, vol, { dragStartFrom: a });
    await expect(row(page, join(mount, 'a.txt'))).toBeVisible();
    expect(readFileSync(join(mount, 'a.txt'), 'utf8')).toBe('A');
    expect(existsSync(join(project, 'a.txt'))).toBe(true);
    // ⌘ forces a move across volumes.
    const b = row(page, join(project, 'b.txt'));
    await stageFiles(page, [join(project, 'b.txt')]);
    await dragFiles(page, vol, { dragStartFrom: b, metaKey: true });
    await expect(row(page, join(mount, 'b.txt'))).toBeVisible();
    expect(existsSync(join(project, 'b.txt'))).toBe(false);
  } finally {
    // Detach first: the home (with the mount point inside) is deleted by dispose().
    detachImage(mount);
    await vt.dispose();
  }
});
