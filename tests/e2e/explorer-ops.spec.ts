import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication } from '@playwright/test';
import { expect, test } from './helpers/test';
import { answerDialogs, answerNextMenu, dialogCalls, paneCount, readText } from './helpers/app';
import { launchExplorer, row, visibleRows } from './helpers/explorer';

const FILES = {
  'src/main.ts': 'main',
  'src/lib/util.ts': 'util',
  'notes.txt': 'notes',
  'README.md': '# readme',
};

async function readClipboardFiles(app: ElectronApplication): Promise<string> {
  return app.evaluate(async ({ clipboard }) => {
    for (const item of await clipboard.read()) {
      const type = 'electron application/osclipboard;format="NSFilenamesPboardType"';
      if (item.types.includes(type)) return (await item.getType(type)).text();
    }
    return '';
  });
}

test('ops: new file and folder inline with validation, rename, undo with ⌘Z and the toast', async () => {
  const vt = await launchExplorer(FILES);
  try {
    const { page, project, tree } = vt;
    // New folder inside the selected folder.
    await row(page, join(project, 'src')).click();
    await page.keyboard.press('Shift+Meta+N');
    const input = page.locator('.explorer-name__input');
    await expect(input).toBeFocused();
    await page.keyboard.type('lib');
    await expect(page.locator('.explorer-name__message')).toHaveText('“lib” already exists here.');
    await page.keyboard.press('Enter');
    await expect(input).toBeFocused(); // refused, still editing
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.press('Backspace');
    await page.keyboard.type('a/b');
    await expect(page.locator('.explorer-name__message')).toContainText('can’t contain “/”');
    await input.fill('components');
    await page.keyboard.press('Enter');
    await expect(row(page, join(project, 'src', 'components'))).toBeVisible();
    expect(existsSync(join(project, 'src', 'components'))).toBe(true);
    await expect(page.locator('.toast').last()).toContainText('Created “components”.');

    // New file from the toolbar goes into the selected folder and opens pinned.
    await page.getByRole('button', { name: 'New file' }).click();
    await page.keyboard.type('Button.tsx');
    await page.keyboard.press('Enter');
    await expect(row(page, join(project, 'src', 'components', 'Button.tsx'))).toBeVisible();
    expect(readFileSync(join(project, 'src', 'components', 'Button.tsx'), 'utf8')).toBe('');
    await expect(page.locator('.pane-header').getByText('Button.tsx')).toBeVisible();

    // Escape cancels a new item.
    await tree.focus();
    await page.keyboard.press('Alt+Meta+N');
    await page.keyboard.type('nope.txt');
    await page.keyboard.press('Escape');
    await expect(page.locator('.explorer-name__input')).toHaveCount(0);
    expect(existsSync(join(project, 'src', 'components', 'nope.txt'))).toBe(false);

    // Rename with ↩: the stem is preselected, typing replaces it, the extension stays.
    await row(page, join(project, 'notes.txt')).click();
    await page.keyboard.press('Enter');
    await expect(input).toBeFocused();
    await page.keyboard.type('todo');
    await page.keyboard.press('Enter');
    await expect(row(page, join(project, 'todo.txt'))).toBeVisible();
    expect(readFileSync(join(project, 'todo.txt'), 'utf8')).toBe('notes');
    await expect(row(page, join(project, 'todo.txt'))).toHaveAttribute('aria-selected', 'true');
    // A case-only rename works on the case-insensitive volume.
    await page.keyboard.press('F2');
    await input.fill('TODO.txt');
    await page.keyboard.press('Enter');
    await expect(row(page, join(project, 'TODO.txt'))).toBeVisible();
    expect(readdirSync(project)).toContain('TODO.txt');

    // ⌘Z (explorer focused) undoes the rename; the toast's Undo undoes the next one back.
    await vt.tree.focus();
    await page.keyboard.press('Meta+Z');
    await expect(row(page, join(project, 'todo.txt'))).toBeVisible();
    await page.keyboard.press('Meta+Z');
    await expect(row(page, join(project, 'notes.txt'))).toBeVisible();
    expect(readFileSync(join(project, 'notes.txt'), 'utf8')).toBe('notes');
    await row(page, join(project, 'notes.txt')).click();
    await page.keyboard.press('Enter');
    await page.keyboard.type('renamed');
    await page.keyboard.press('Enter');
    await expect(row(page, join(project, 'renamed.txt'))).toBeVisible();
    await page
      .locator('.toast')
      .filter({ hasText: 'Renamed to “renamed.txt”' })
      .last()
      .getByRole('button', { name: 'Undo' })
      .click();
    await expect(row(page, join(project, 'notes.txt'))).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('ops: trash, duplicate, cut/paste, Finder clipboard, copy path, conflicts', async () => {
  const vt = await launchExplorer(FILES);
  try {
    const { page, project, app, trash, tree } = vt;
    // Move to Trash with ⌘⌫ (test Trash directory; never the real one).
    await row(page, join(project, 'README.md')).click();
    await page.keyboard.press('Meta+Backspace');
    await expect(row(page, join(project, 'README.md'))).toHaveCount(0);
    expect(readdirSync(trash)).toEqual(['README.md']);
    await expect(page.locator('.toast').last()).toContainText('Moved “README.md” to the Trash.');
    // Undo (toast) moves it back out of the Trash; ⌘Z then undoes the next Move to Trash.
    await page
      .locator('.toast')
      .filter({ hasText: 'Moved “README.md” to the Trash.' })
      .getByRole('button', { name: 'Undo' })
      .click();
    await expect(row(page, join(project, 'README.md'))).toBeVisible();
    expect(readdirSync(trash)).toEqual([]);
    expect(readFileSync(join(project, 'README.md'), 'utf8')).toBe(FILES['README.md']);
    await row(page, join(project, 'README.md')).click();
    await page.keyboard.press('Meta+Backspace');
    await expect(row(page, join(project, 'README.md'))).toHaveCount(0);
    await tree.focus();
    await page.keyboard.press('Meta+Z');
    await expect(row(page, join(project, 'README.md'))).toBeVisible();
    await row(page, join(project, 'README.md')).click();
    await page.keyboard.press('Meta+Backspace');
    await expect(row(page, join(project, 'README.md'))).toHaveCount(0);
    expect(readdirSync(trash)).toEqual(['README.md']);

    // Duplicate from the context menu.
    await answerNextMenu(app, 'duplicate');
    await row(page, join(project, 'notes.txt')).click({ button: 'right' });
    await expect(row(page, join(project, 'notes copy.txt'))).toBeVisible();
    expect(readFileSync(join(project, 'notes copy.txt'), 'utf8')).toBe('notes');

    // Cut + paste moves (into the selected folder); the cut row is faded meanwhile.
    await row(page, join(project, 'notes copy.txt')).click();
    await page.keyboard.press('Meta+X');
    await expect(row(page, join(project, 'notes copy.txt'))).toHaveClass(/explorer-row--faded/);
    await row(page, join(project, 'src')).click();
    await page.keyboard.press('Meta+V');
    await expect(row(page, join(project, 'src', 'notes copy.txt'))).toBeVisible();
    expect(existsSync(join(project, 'notes copy.txt'))).toBe(false);

    // ⌘C puts the files on the system clipboard the way Finder does.
    await row(page, join(project, 'notes.txt')).click();
    await page.keyboard.press('Meta+C');
    await expect.poll(() => readClipboardFiles(app)).toContain(join(project, 'notes.txt'));
    // Pasting into the same folder keeps both ("notes copy.txt").
    await page.keyboard.press('Meta+V');
    await expect(row(page, join(project, 'notes copy.txt'))).toBeVisible();

    // Files copied in Finder (clipboard file list) paste in as copies.
    const external = join(vt.home, 'from-finder.txt');
    writeFileSync(external, 'finder');
    await app.evaluate(async ({ clipboard, ClipboardItem }, path) => {
      const plist = `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><array><string>${path}</string></array></plist>`;
      await clipboard.write([
        new ClipboardItem({
          'electron application/osclipboard;format="NSFilenamesPboardType"': plist,
        }),
      ]);
    }, external);
    await tree.focus();
    await row(page, join(project, 'notes.txt')).click();
    await page.keyboard.press('Meta+V');
    await expect(row(page, join(project, 'from-finder.txt'))).toBeVisible();
    expect(existsSync(external)).toBe(true);

    // Name conflict on paste: Replace (old one goes to the Trash).
    writeFileSync(join(project, 'src', 'from-finder.txt'), 'old');
    await answerDialogs(app, 0);
    await row(page, join(project, 'src')).click();
    await page.keyboard.press('Meta+V');
    await expect.poll(() => readText(join(project, 'src', 'from-finder.txt'))).toBe('finder');
    const calls = await dialogCalls(app);
    expect(calls.at(-1)?.message).toBe('“from-finder.txt” already exists in “src”.');
    expect(readdirSync(trash)).toContain('from-finder.txt');
    // Keep both.
    await answerDialogs(app, 1);
    await page.keyboard.press('Meta+V');
    await expect(row(page, join(project, 'src', 'from-finder copy.txt'))).toBeVisible();
    // Skip.
    const before = readdirSync(join(project, 'src')).sort();
    await answerDialogs(app, 2);
    await page.keyboard.press('Meta+V');
    await expect.poll(async () => (await dialogCalls(app)).length).toBe(1);
    await page.waitForTimeout(300);
    expect(readdirSync(join(project, 'src')).sort()).toEqual(before);

    // Copy path / relative path.
    await row(page, join(project, 'src', 'main.ts')).click();
    await page.keyboard.press('Alt+Meta+C');
    await expect
      .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(join(project, 'src', 'main.ts'));
    await page.keyboard.press('Shift+Alt+Meta+C');
    await expect
      .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe('src/main.ts');
  } finally {
    await vt.dispose();
  }
});

test('ops: opening files (preview, pinned, to the side), open terminal here, reveal in Finder', async () => {
  const vt = await launchExplorer(FILES);
  try {
    const { page, project, app } = vt;
    await row(page, join(project, 'notes.txt')).click();
    await expect.poll(() => paneCount(page)).toBe(2);
    await expect(page.locator('.pane-header__title--preview')).toHaveText('notes.txt');
    // The next single click replaces the preview item.
    await row(page, join(project, 'README.md')).click();
    await expect(page.locator('.pane-header__title--preview')).toHaveText('README.md');
    await expect(page.locator('.pane-header').getByText('notes.txt')).toHaveCount(0);
    // Double click pins it.
    await row(page, join(project, 'README.md')).dblclick();
    await expect(page.locator('.pane-header__title--preview')).toHaveCount(0);
    await expect(page.locator('.pane-header').getByText('README.md')).toBeVisible();
    // ⌥-click opens to the side.
    await row(page, join(project, 'notes.txt')).click({ modifiers: ['Alt'] });
    await expect.poll(() => paneCount(page)).toBe(3);

    // Open Terminal Here (context menu on a folder) opens a tab in that folder.
    await answerNextMenu(app, 'terminalHere');
    await row(page, join(project, 'src')).click({ button: 'right' });
    await expect(page.locator('.tab')).toHaveCount(2);
    await expect(page.locator('.status-bar__cwd')).toContainText('project/src');

    // Reveal in Finder goes through the shell.
    await app.evaluate(({ shell }) => {
      const calls: string[] = [];
      (globalThis as { __vtRevealed?: string[] }).__vtRevealed = calls;
      shell.showItemInFolder = (path: string) => {
        calls.push(path);
      };
    });
    await answerNextMenu(app, 'reveal');
    await row(page, join(project, 'notes.txt')).click({ button: 'right' });
    await expect
      .poll(() => app.evaluate(() => (globalThis as { __vtRevealed?: string[] }).__vtRevealed))
      .toEqual([join(project, 'notes.txt')]);
    expect(await visibleRows(page)).toContain('notes.txt');
  } finally {
    await vt.dispose();
  }
});
