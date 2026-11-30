/**
 * Flows across features (explorer ⇄ editor ⇄ diff ⇄ quick open ⇄ terminal) on a local workspace:
 * explorer operations re-key open documents, deletes show up in editors, and every "reveal in
 * explorer" path ends in the tree.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import {
  answerNextMenu,
  menuCommand,
  metaClickTerminalText,
  runInTerminal,
  terminalText,
  readText,
} from './helpers/app';
import { editorContent, editorText, modifiedMarks, paneTitles, quickOpen } from './helpers/editor';
import { dragFiles, launchExplorer, row, stageFiles } from './helpers/explorer';

const FILES = {
  'src/app.ts': 'export const a = 1;\n',
  'src/deep/util.ts': 'export const u = 1;\nexport const v = 2;\n',
  'notes.md': '# Notes\n',
  'dst/.keep': '',
};

function gitInit(root: string): void {
  const git = (...args: string[]): void => {
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: root });
  };
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'initial');
}

/** Types at the end of the focused editor's document. */
async function typeAtEnd(page: Page, text: string): Promise<void> {
  await editorContent(page).click();
  await page.keyboard.press('Meta+ArrowDown');
  await page.keyboard.type(text);
}

test('explorer rename and move keep open dirty buffers; Open Changes; delete shows the deleted state', async () => {
  const vt = await launchExplorer(FILES);
  try {
    const { page, project, app } = vt;
    gitInit(project);
    writeFileSync(join(project, 'notes.md'), '# Notes\nchanged\n');

    // Open Changes from the explorer → a diff item against HEAD.
    await page.getByRole('button', { name: 'Refresh' }).click();
    await expect(row(page, join(project, 'notes.md')).locator('.explorer-row__git')).toHaveText(
      'M',
    );
    await answerNextMenu(app, 'openDiff');
    await row(page, join(project, 'notes.md')).click({ button: 'right' });
    await expect(page.locator('.diff-view__host')).toBeVisible();
    await expect(page.locator('.diff-view__host')).toContainText('changed');

    // A dirty buffer survives a rename in the explorer and follows the new name.
    await row(page, join(project, 'src')).click();
    await page.keyboard.press('ArrowRight');
    await row(page, join(project, 'src', 'app.ts')).dblclick();
    await typeAtEnd(page, '// unsaved');
    await expect(modifiedMarks(page)).toHaveCount(1);
    await row(page, join(project, 'src', 'app.ts')).click();
    await page.keyboard.press('Enter');
    await page.keyboard.type('main');
    await page.keyboard.press('Enter');
    await expect(row(page, join(project, 'src', 'main.ts'))).toBeVisible();
    expect(await paneTitles(page)).toContain('main.ts');
    await expect(modifiedMarks(page)).toHaveCount(1);
    expect(await editorText(page)).toBe('export const a = 1;\n// unsaved');

    // …and a move of its folder (drag into dst).
    await stageFiles(page, [join(project, 'notes.md')]); // (internal drag: the payload counts)
    await dragFiles(page, row(page, join(project, 'dst')), {
      dragStartFrom: row(page, join(project, 'src')),
    });
    await expect(row(page, join(project, 'dst', 'src'))).toBeVisible();
    await editorContent(page).click();
    await page.keyboard.press('Meta+S');
    await expect
      .poll(() => readText(join(project, 'dst', 'src', 'main.ts')))
      .toBe('export const a = 1;\n// unsaved');
    expect(existsSync(join(project, 'src'))).toBe(false);
    await expect(modifiedMarks(page)).toHaveCount(0);

    // Moving an open file to the Trash: its editor shows the deleted state.
    await expect(row(page, join(project, 'dst', 'src', 'main.ts'))).toBeVisible();
    await row(page, join(project, 'dst', 'src', 'main.ts')).click();
    await page.keyboard.press('Meta+Backspace');
    await expect(row(page, join(project, 'dst', 'src', 'main.ts'))).toHaveCount(0);
    await expect(page.locator('.item-banner')).toContainText('This file was deleted on disk.');
    // Undo puts it back: the editor reads it again and the banner goes away.
    await vt.tree.focus();
    await page.keyboard.press('Meta+Z');
    await expect(row(page, join(project, 'dst', 'src', 'main.ts'))).toBeVisible();
    await expect(page.locator('.item-banner')).toHaveCount(0);
    await expect(editorContent(page)).toContainText('// unsaved');
  } finally {
    await vt.dispose();
  }
});

test('reveal in explorer from an editor opened by quick open and by ⌘-click in a terminal', async () => {
  const vt = await launchExplorer(FILES);
  try {
    const { page, project, app } = vt;
    const util = join(project, 'src', 'deep', 'util.ts');
    await expect(row(page, util)).toHaveCount(0); // collapsed

    await quickOpen(page, 'util.ts');
    await expect(editorContent(page)).toContainText('export const u');
    await menuCommand(app, 'editor.revealInExplorer');
    await expect(row(page, util)).toBeVisible();
    await expect(row(page, util)).toHaveAttribute('aria-selected', 'true');

    // Collapse again, then come from a path printed in the terminal.
    await page.getByRole('button', { name: 'Collapse all folders' }).click();
    await expect(row(page, util)).toHaveCount(0);
    await page.locator('.pane').first().click();
    await runInTerminal(page, "printf 'see src/deep/util.ts:2\\n'");
    await expect.poll(() => terminalText(page)).toContain('\nsee src/deep/util.ts:2');
    await metaClickTerminalText(page, 'see src', 6);
    await expect(page.locator('.editor-status')).toContainText('Ln 2');
    await menuCommand(app, 'editor.revealInExplorer');
    await expect(row(page, util)).toBeVisible();
    await expect(row(page, util)).toHaveAttribute('aria-selected', 'true');
  } finally {
    await vt.dispose();
  }
});
