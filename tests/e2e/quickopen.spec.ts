import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import {
  launchApp,
  launchWithWorkspace,
  runInTerminal,
  terminalText,
  readText,
} from './helpers/app';
import { editorContent, modifiedMarks, quickOpen } from './helpers/editor';

test('quick open: recent files first, fuzzy match, path:line, :line, tabs and workspaces', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    mkdirSync(join(project, 'src', 'components'), { recursive: true });
    writeFileSync(join(project, 'src', 'components', 'ModalDialog.tsx'), 'one\ntwo\nthree\n');
    writeFileSync(join(project, 'src', 'main.ts'), 'a\nb\nc\nd\n');
    writeFileSync(join(project, 'README.md'), '# hi\n');
    await quickOpen(page, 'README.md');
    await quickOpen(page, 'main.ts');

    await page.keyboard.press('Meta+P');
    const options = page.locator('.palette__option');
    // Empty query: most recently opened first, then open items / tabs / workspaces, under one
    // header per group (not a label repeated on every row).
    await expect(options.nth(0)).toContainText('main.ts');
    await expect(options.nth(1)).toContainText('README.md');
    await expect(page.locator('.palette__group')).toHaveText([
      'Recently opened',
      'Open items',
      'Tabs',
      'Workspaces',
    ]);
    await expect(page.locator('.quick-open__kind')).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(page.locator('.palette')).toHaveCount(0);

    // Fuzzy: word starts of the path.
    await quickOpen(page, 'scmd', { expect: 'ModalDialog.tsx' });
    await expect(editorContent(page)).toContainText('three');

    // path:line:col jumps there.
    await quickOpen(page, 'main.ts:3:1', { expect: 'main.ts' });
    await expect(page.locator('.editor-status')).toContainText('Ln 3, Col 1');
    // ":line" jumps in the active editor.
    await page.keyboard.press('Meta+P');
    await page.getByRole('combobox', { name: 'Quick open' }).fill(':2');
    await expect(options.first()).toContainText('Go to line 2');
    await page.keyboard.press('Enter');
    await expect(page.locator('.editor-status')).toContainText('Ln 2, Col 1');

    // Tabs are listed and selectable.
    await page.keyboard.press('Meta+T');
    await expect(page.locator('.tab-bar [role="tab"]')).toHaveCount(2);
    await page.keyboard.press('Meta+P');
    await page.getByRole('combobox', { name: 'Quick open' }).fill('main');
    await expect(options.filter({ hasText: 'Open item' }).first()).toBeVisible();
    await options.filter({ hasText: 'Open item' }).first().click();
    await expect(editorContent(page)).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('quick open stays fast on a 50 000-file tree', async () => {
  test.setTimeout(120_000);
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    for (let a = 0; a < 100; a++) {
      const dir = join(project, `pkg${a}`, 'src');
      mkdirSync(dir, { recursive: true });
      for (let b = 0; b < 500; b++) writeFileSync(join(dir, `module${b}.ts`), '');
    }
    writeFileSync(join(project, 'pkg42', 'src', 'TargetWidget.tsx'), 'found\n');
    const input = page.getByRole('combobox', { name: 'Quick open' });
    let started = Date.now();
    await page.keyboard.press('Meta+P');
    await input.fill('targetwidget');
    await expect(page.locator('.palette__option').first()).toContainText('TargetWidget.tsx', {
      timeout: 30_000,
    });
    console.log(
      `quick open: first listing of 50 001 files → match shown ${Date.now() - started} ms`,
    );
    await page.keyboard.press('Escape');

    // Cached: opening and matching again is immediate.
    started = Date.now();
    await page.keyboard.press('Meta+P');
    await expect(input).toBeVisible();
    const visibleMs = Date.now() - started;
    await input.fill('tgtw');
    await expect(page.locator('.palette__option').first()).toContainText('TargetWidget.tsx');
    const matchMs = Date.now() - started;
    console.log(`quick open (cached): palette visible ${visibleMs} ms, match shown ${matchMs} ms`);
    expect(matchMs).toBeLessThan(1000);
    // Typing never waits for ranking: every keystroke lands in the field at once.
    started = Date.now();
    await input.pressSequentially('xyz');
    expect(Date.now() - started).toBeLessThan(500);
    await expect(input).toHaveValue('tgtwxyz');
    await page.keyboard.press('Enter');
  } finally {
    await vt.dispose();
  }
});

test('⌘-click on "file:line:col" printed in a terminal opens it there; missing paths are not links', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    mkdirSync(join(project, 'src'));
    writeFileSync(join(project, 'src', 'app.ts'), 'line one\nline two is here\n');
    await runInTerminal(page, "printf 'error at src/app.ts:2:6\\nalso nope/missing.ts:1\\n'");
    await expect.poll(() => terminalText(page)).toContain('\nalso nope/missing.ts:1');

    const clickOn = async (text: string, offset: number): Promise<void> => {
      const row = page.locator('[data-terminal] .xterm-rows > div', { hasText: text }).last();
      const box = await row.boundingBox();
      if (!box) throw new Error('row not visible');
      const charWidth = box.width / 80;
      const x = box.x + charWidth * offset;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.keyboard.down('Meta');
      await page.mouse.move(x + 1, y);
      await page.waitForTimeout(150);
      await page.mouse.click(x + 1, y);
      await page.keyboard.up('Meta');
    };
    await clickOn('also nope', 8);
    await page.waitForTimeout(300);
    await expect(editorContent(page)).toHaveCount(0);

    await clickOn('error at src', 12);
    await expect(editorContent(page)).toContainText('line two is here');
    await expect(page.locator('.editor-status')).toContainText('Ln 2, Col 6');
  } finally {
    await vt.dispose();
  }
});

test('hot exit: unsaved changes survive quitting the app and are restored as dirty', async () => {
  const vt = await launchWithWorkspace();
  let second: Awaited<ReturnType<typeof launchApp>> | null = null;
  try {
    const { page, project, home } = vt;
    writeFileSync(join(project, 'draft.md'), 'saved\n');
    await quickOpen(page, 'draft.md');
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('unsaved words');
    await expect(modifiedMarks(page)).toHaveCount(1);
    // Backups are written shortly after typing stops.
    await expect.poll(() => readBackups(home)).toContain('unsaved words');
    await vt.quit();

    second = await launchApp({ home });
    const relaunched = second.page;
    await expect(editorContent(relaunched)).toContainText('savedunsaved words');
    await expect(modifiedMarks(relaunched)).toHaveCount(1);
    await expect(relaunched.locator('.item-banner')).toContainText('were restored');
    expect(readFileSync(join(project, 'draft.md'), 'utf8')).toBe('saved\n');
    await relaunched.keyboard.press('Meta+S');
    await expect.poll(() => readText(join(project, 'draft.md'))).toBe('saved\nunsaved words');
    await expect.poll(() => readBackups(home)).toBe('');
  } finally {
    if (second) await second.dispose();
    else await vt.dispose();
  }
});

test('hot exit after a crash, with the file changed on disk meanwhile: restored dirty, conflict shown', async () => {
  const vt = await launchWithWorkspace();
  let second: Awaited<ReturnType<typeof launchApp>> | null = null;
  try {
    const { page, project, home, app } = vt;
    writeFileSync(join(project, 'crash.md'), 'saved\n');
    await quickOpen(page, 'crash.md');
    await editorContent(page).click();
    await page.keyboard.press('Meta+ArrowDown');
    await page.keyboard.type('typed before the crash');
    await expect.poll(() => readBackups(home)).toContain('typed before the crash');
    // The app dies without any chance to clean up (no quit, no unload handlers).
    const pid = app.process().pid ?? 0;
    process.kill(pid, 'SIGKILL');
    await expect.poll(() => isRunning(pid)).toBe(false);
    writeFileSync(join(project, 'crash.md'), 'changed elsewhere\n');

    second = await launchApp({ home });
    const relaunched = second.page;
    await expect(editorContent(relaunched)).toContainText('savedtyped before the crash');
    await expect(modifiedMarks(relaunched)).toHaveCount(1);
    // The disk moved on since the backup's base: the buffer is kept and the conflict offered.
    await expect(relaunched.locator('.item-banner')).toContainText(
      'This file changed on disk and you have unsaved changes.',
    );
    expect(readFileSync(join(project, 'crash.md'), 'utf8')).toBe('changed elsewhere\n');
  } finally {
    if (second) await second.dispose();
    else await vt.dispose();
  }
});

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readBackups(home: string): string {
  const dir = join(home, 'backups');
  try {
    return readdirSync(dir)
      .map((name) => readFileSync(join(dir, name), 'utf8'))
      .join('\n');
  } catch {
    return '';
  }
}
