import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import type { VtermBridge } from '@shared/ipc/contract';
import {
  answerDialogs,
  dialogCalls,
  launchWithWorkspace,
  paneCount,
  readText,
} from './helpers/app';
import { editorContent, editorText, modifiedMarks, quickOpen } from './helpers/editor';

test('open → edit → save keeps encoding, line endings and mode; dirty dot and status bar follow', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    const file = join(project, 'notes.txt');
    // UTF-8 with BOM and CRLF line endings, executable bit set.
    writeFileSync(
      file,
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('first\r\nsecond\r\n')]),
    );
    chmodSync(file, 0o755);
    await quickOpen(page, 'notes.txt');
    await expect(editorContent(page)).toBeVisible();
    expect(await editorText(page)).toBe('first\nsecond\n');
    const status = page.locator('.editor-status');
    await expect(status).toContainText('Ln 1, Col 1');
    await expect(status).toContainText('UTF-8 BOM');
    await expect(status).toContainText('CRLF');

    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('third');
    await expect(modifiedMarks(page)).toHaveCount(1);
    await expect(status).toContainText('Ln 3, Col 6');
    await page.keyboard.press('Meta+S');
    await expect(modifiedMarks(page)).toHaveCount(0);
    expect([...readFileSync(file)]).toEqual([
      0xef,
      0xbb,
      0xbf,
      ...Buffer.from('first\r\nsecond\r\nthird'),
    ]);
    expect(statSync(file).mode & 0o777).toBe(0o755);

    // Editing back to the saved text makes the buffer clean again.
    await page.keyboard.type('!');
    await expect(modifiedMarks(page)).toHaveCount(1);
    await page.keyboard.press('Backspace');
    await expect(modifiedMarks(page)).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('an immutable file (chflags uchg) is not saved: ⌘S says it is read-only and keeps the edits; a hidden one stays hidden', async () => {
  const vt = await launchWithWorkspace();
  const { page, project } = vt;
  const locked = join(project, 'locked.txt');
  const hidden = join(project, 'hidden.txt');
  try {
    writeFileSync(locked, 'original\n');
    writeFileSync(hidden, 'secret\n');
    execFileSync('chflags', ['hidden', hidden]);
    await quickOpen(page, 'locked.txt');
    await expect(editorContent(page)).toHaveText('original');
    // Locked after opening, as `chflags uchg` in a terminal would.
    execFileSync('chflags', ['uchg', locked]);
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('edited');
    await page.keyboard.press('Meta+S');
    const toast = page.locator('.toast--error', { hasText: 'locked.txt' });
    await expect(toast.locator('.toast__text')).toHaveText(
      'locked.txt is read-only, so it was not changed. Your edits are still here.',
    );
    await expect(modifiedMarks(page)).toHaveCount(1);
    expect(await editorText(page)).toBe('original\nedited');
    expect(readFileSync(locked, 'utf8')).toBe('original\n');
    expect(execFileSync('ls', ['-lO', locked], { encoding: 'utf8' })).toContain(' uchg ');

    const inode = statSync(hidden).ino;
    await quickOpen(page, 'hidden.txt');
    await expect(editorContent(page)).toHaveText('secret');
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('saved');
    await page.keyboard.press('Meta+S');
    await expect(modifiedMarks(page)).toHaveCount(1); // the locked buffer is still dirty
    await expect.poll(() => readText(hidden)).toBe('secret\nsaved');
    expect(statSync(hidden).ino).not.toBe(inode); // replaced through a temp file, flag carried
    expect(execFileSync('ls', ['-lO', hidden], { encoding: 'utf8' })).toContain(' hidden ');
  } finally {
    // An immutable file would make removing the temp project fail.
    if (existsSync(locked)) execFileSync('chflags', ['nouchg', locked]);
    await vt.dispose();
  }
});

test('external changes: a clean buffer reloads silently, a dirty one shows Reload / Keep mine / Compare', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    const file = join(project, 'live.md');
    writeFileSync(file, 'one\ntwo\nthree\n');
    await quickOpen(page, 'live.md');
    await expect(editorContent(page)).toContainText('three');
    // Cursor on line 3: a reload that changes line 1 keeps it on the same text.
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowUp');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    writeFileSync(file, 'ONE (edited elsewhere)\ntwo\nthree\n');
    await expect(editorContent(page)).toContainText('ONE (edited elsewhere)');
    await expect(page.locator('.editor-status')).toContainText('Ln 3, Col 1');
    await expect(page.locator('.item-banner')).toHaveCount(0);
    await expect(modifiedMarks(page)).toHaveCount(0);

    // Dirty buffer + external change → conflict banner.
    await page.keyboard.type('mine ');
    writeFileSync(file, 'theirs\n');
    const banner = page.locator('.item-banner');
    await expect(banner).toContainText('changed on disk and you have unsaved changes');
    // Compare opens the buffer-vs-disk diff to the side.
    await banner.getByRole('button', { name: 'Compare' }).click();
    await expect(page.locator('.diff-view[data-diff="disk"]')).toBeVisible();
    await expect(page.locator('.diff-view .cm-mergeView')).toContainText('theirs');
    await expect(page.locator('.diff-view .cm-mergeView')).toContainText('mine three');
    // Back in the editor (the diff opened to the side): Keep mine keeps the buffer dirty and
    // hides the banner.
    await page.locator('.document-editor__host .cm-content').first().click();
    await page.locator('.item-banner').getByRole('button', { name: 'Keep Mine' }).click();
    await expect(page.locator('.item-banner')).toHaveCount(0);
    await expect(modifiedMarks(page).first()).toBeVisible();
    // Saving now overwrites without asking (the disk version was acknowledged).
    await page.keyboard.press('Meta+S');
    await expect.poll(() => readText(file)).toContain('mine three');

    // Another conflict, this time resolved with Reload.
    await editorContent(page).click();
    await page.keyboard.type('x');
    writeFileSync(file, 'from disk\n');
    await page.locator('.item-banner').getByRole('button', { name: 'Reload' }).click();
    await expect(editorContent(page)).toHaveText('from disk');
    await expect(modifiedMarks(page)).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('deleted on disk is shown, saving recreates the file; saving over a changed file asks', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project, app } = vt;
    const { rmSync } = await import('node:fs');
    const file = join(project, 'gone.txt');
    writeFileSync(file, 'keep me\n');
    await quickOpen(page, 'gone.txt');
    await expect(editorContent(page)).toContainText('keep me');
    rmSync(file);
    const banner = page.locator('.item-banner');
    await expect(banner).toContainText('deleted on disk');
    await banner.getByRole('button', { name: 'Save' }).click();
    await expect
      .poll(() => (existsSync(file) ? readFileSync(file, 'utf8') : null))
      .toBe('keep me\n');
    await expect(banner).toHaveCount(0);

    // Unsaved edits + a write we did not see as an event yet → the save asks first.
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowUp');
    await page.keyboard.type('A');
    writeFileSync(file, 'external\n');
    await expect(banner).toBeVisible();
    await answerDialogs(app, 2); // "Cancel"
    await page.keyboard.press('Meta+S');
    await expect.poll(async () => (await dialogCalls(app)).length).toBe(1);
    expect((await dialogCalls(app))[0]?.message).toContain('has changed on disk');
    expect(readFileSync(file, 'utf8')).toBe('external\n');
    await answerDialogs(app, 0); // "Save Anyway"
    await page.keyboard.press('Meta+S');
    await expect.poll(() => readText(file)).toBe('Akeep me\n');
  } finally {
    await vt.dispose();
  }
});

test("two panes on one file stay in sync; closing the last dirty one asks Save / Don't Save / Cancel", async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project, app } = vt;
    const file = join(project, 'shared.ts');
    writeFileSync(file, 'const a = 1;\n');
    await quickOpen(page, 'shared.ts');
    await quickOpen(page, 'shared.ts', { toSide: true });
    await expect(page.locator('.document-editor__host')).toHaveCount(2);
    await editorContent(page, 0).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('const b = 2;');
    await expect(editorContent(page, 1)).toContainText('const b = 2;');
    await editorContent(page, 1).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type(' // both');
    await expect(editorContent(page, 0)).toContainText('const b = 2; // both');
    await expect(modifiedMarks(page)).toHaveCount(2);

    // Closing one of two items of a dirty document does not ask.
    await answerDialogs(app, 2);
    await page.keyboard.press('Meta+W');
    await expect(page.locator('.document-editor__host')).toHaveCount(1);
    expect(await dialogCalls(app)).toHaveLength(0);

    // The last one asks; Cancel keeps it open, Don't Save discards.
    await editorContent(page, 0).click();
    await page.keyboard.press('Meta+W');
    await expect.poll(async () => (await dialogCalls(app)).length).toBe(1);
    expect((await dialogCalls(app))[0]?.message).toContain('“shared.ts”');
    await expect(page.locator('.document-editor__host')).toHaveCount(1);
    await answerDialogs(app, 1);
    await page.keyboard.press('Meta+W');
    await expect(page.locator('.document-editor__host')).toHaveCount(0);
    expect(readFileSync(file, 'utf8')).toBe('const a = 1;\n');

    // Save on close writes the file.
    await quickOpen(page, 'shared.ts');
    await expect(editorContent(page)).toHaveText('const a = 1;');
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowUp');
    await page.keyboard.type('// saved on close\n');
    await answerDialogs(app, 0);
    await page.keyboard.press('Meta+W');
    await expect.poll(() => readText(file)).toBe('// saved on close\nconst a = 1;\n');
    expect(await paneCount(page)).toBe(1);
  } finally {
    await vt.dispose();
  }
});

test('binary, large, missing and invalid UTF-8 files show their states', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    writeFileSync(join(project, 'blob.bin'), Buffer.from([0, 1, 2, 3, 0, 255]));
    writeFileSync(join(project, 'big.log'), Buffer.alloc(11 * 1024 * 1024, 'x'));
    writeFileSync(join(project, 'latin1.txt'), Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]));
    await quickOpen(page, 'blob.bin');
    await expect(page.getByRole('heading', { name: 'Binary file' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Open with Default App' })).toBeVisible();

    await quickOpen(page, 'big.log');
    await expect(page.getByRole('heading', { name: 'Large file' })).toBeVisible();
    await page.getByRole('button', { name: 'Open Read-Only' }).click();
    await expect(page.locator('.item-banner')).toContainText('read-only');
    await expect(page.locator('.editor-status')).toContainText('Read-only');

    await quickOpen(page, 'latin1.txt');
    await expect(page.locator('.item-banner')).toContainText('not valid UTF-8');
    await editorContent(page).click();
    await page.keyboard.type('zzz');
    expect(await editorText(page)).toBe('caf�\n');
  } finally {
    await vt.dispose();
  }
});

test('Save All writes every dirty buffer; the editor follows a live theme switch', async () => {
  const vt = await launchWithWorkspace({ settings: { 'appearance.colorScheme': 'dark' } });
  try {
    const { page, project } = vt;
    writeFileSync(join(project, 'one.ts'), 'const one = 1;\n');
    writeFileSync(join(project, 'two.ts'), 'const two = 2;\n');
    await quickOpen(page, 'one.ts');
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('// a');
    await quickOpen(page, 'two.ts', { toSide: true });
    await editorContent(page, 1).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('// b');
    await expect(modifiedMarks(page)).toHaveCount(2);
    await page.keyboard.press('Alt+Meta+S');
    await expect(modifiedMarks(page)).toHaveCount(0);
    expect(readFileSync(join(project, 'one.ts'), 'utf8')).toBe('const one = 1;\n// a');
    expect(readFileSync(join(project, 'two.ts'), 'utf8')).toBe('const two = 2;\n// b');

    // Theme switch while the editor is open: its colours come from the theme's tokens live.
    const colours = (): Promise<{ background: string; keyword: string }> =>
      page.evaluate(() => {
        const editor = document.querySelector('.document-editor__host .cm-editor');
        const keyword = [...document.querySelectorAll('.document-editor__host .cm-line span')].find(
          (span) => span.textContent === 'const',
        );
        return {
          background: editor ? getComputedStyle(editor).backgroundColor : '',
          keyword: keyword ? getComputedStyle(keyword).color : '',
        };
      });
    await expect.poll(async () => (await colours()).keyword).not.toBe('');
    const dark = await colours();
    await page.evaluate(() =>
      (window as unknown as { vterm: VtermBridge }).vterm.settings.set(
        'appearance.colorScheme',
        'light',
      ),
    );
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect.poll(async () => (await colours()).background).not.toBe(dark.background);
    expect((await colours()).keyword).not.toBe(dark.keyword);
    expect(await editorText(page)).toBe('const one = 1;\n// a');
  } finally {
    await vt.dispose();
  }
});
