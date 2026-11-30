import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { launchWithWorkspace, menuCommand } from './helpers/app';
import { editorContent, quickOpen } from './helpers/editor';

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: cwd,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
    },
  });
}

test('diff of a modified file against HEAD: side by side and unified, new and deleted files', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project, app } = vt;
    git(project, 'init', '-q');
    writeFileSync(join(project, 'app.ts'), 'const a = 1;\nconst b = 2;\nconst c = 3;\n');
    writeFileSync(join(project, 'old.ts'), 'bye\n');
    git(project, 'add', '.');
    git(project, 'commit', '-q', '-m', 'init');
    writeFileSync(
      join(project, 'app.ts'),
      'const a = 1;\nconst b = 20;\nconst c = 3;\nconst d = 4;\n',
    );

    await quickOpen(page, 'app.ts');
    await expect(editorContent(page)).toContainText('const d = 4;');
    await menuCommand(app, 'editor.openChanges');
    const diff = page.locator('.diff-view[data-diff="head"]');
    await expect(diff.locator('.cm-mergeView')).toBeVisible();
    await expect(diff.locator('.cm-merge-a')).toContainText('const b = 2;');
    await expect(diff.locator('.cm-merge-b')).toContainText('const b = 20;');
    await expect(diff.locator('[data-diff-stats]')).toHaveText('+2 −1');
    await expect(
      page.locator('.pane-tab__title').filter({ hasText: 'app.ts (Changes)' }),
    ).toBeVisible();

    await diff.getByRole('radio', { name: 'Unified' }).click();
    await expect(diff.locator('.cm-mergeView')).toHaveCount(0);
    await expect(diff.locator('.cm-deletedChunk').first()).toContainText('const b = 2;');
    await expect(diff.locator('.cm-content')).toContainText('const b = 20;');

    // The diff follows the file on disk.
    writeFileSync(join(project, 'app.ts'), 'const a = 1;\nconst b = 2;\nconst c = 3;\n');
    await expect(diff.getByText('No changes against HEAD.')).toBeVisible();

    // New (untracked) file and a deleted one.
    writeFileSync(join(project, 'new.ts'), 'fresh\n');
    await quickOpen(page, 'new.ts');
    await menuCommand(app, 'editor.openChanges');
    await expect(page.getByText('New file — it is not part of HEAD yet.')).toBeVisible();
    await quickOpen(page, 'old.ts');
    rmSync(join(project, 'old.ts'));
    await menuCommand(app, 'editor.openChanges');
    await expect(page.getByText('This file was deleted in the working tree.')).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('diff outside a repository explains itself', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project, app } = vt;
    writeFileSync(join(project, 'plain.txt'), 'x\n');
    await quickOpen(page, 'plain.txt');
    await menuCommand(app, 'editor.openChanges');
    await expect(page.getByText('This file is not inside a git repository')).toBeVisible();
  } finally {
    await vt.dispose();
  }
});

test('workspace search streams grouped results, honours options and opens at the line', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, project } = vt;
    mkdirSync(join(project, 'src'));
    mkdirSync(join(project, 'dist'));
    writeFileSync(join(project, 'src', 'one.ts'), 'alpha\nconst needle = 1;\nNeedle();\n');
    writeFileSync(join(project, 'src', 'two.ts'), 'x\ny\nreturn needle;\n');
    writeFileSync(join(project, 'dist', 'bundle.js'), 'needle');
    writeFileSync(join(project, 'ignored.log'), 'needle');
    writeFileSync(join(project, '.gitignore'), '*.log\n');

    await page.keyboard.press('Shift+Meta+F');
    const input = page.getByRole('textbox', { name: 'Search', exact: true });
    await expect(input).toBeFocused();
    await input.fill('needle');
    const counts = page.locator('[data-search-counts]');
    await expect(counts).toHaveText('4 results in 3 files');
    await expect(page.getByRole('treeitem', { name: /one\.ts/ })).toBeVisible();

    await page.getByRole('button', { name: 'Match case' }).click();
    await expect(counts).toHaveText('3 results in 3 files');
    await page.getByRole('button', { name: 'Show filters' }).click();
    await page.getByRole('textbox', { name: 'Files to exclude' }).fill('dist');
    await expect(counts).toHaveText('2 results in 2 files');
    await page.getByRole('checkbox', { name: 'Respect .gitignore' }).uncheck();
    await expect(counts).toHaveText('3 results in 3 files');
    await page.getByRole('checkbox', { name: 'Respect .gitignore' }).check();

    // Invalid regular expressions and globs are reported in words, ripgrep's text as the detail.
    await page.getByRole('button', { name: 'Use regular expression' }).click();
    await input.fill('need(le');
    const status = page.locator('.search-view__status-text--danger');
    await expect(status).toContainText('The search text is not a valid regular expression.');
    await expect(status.locator('[data-search-detail]')).toContainText(
      'Details: rg: regex parse error',
    );
    await input.fill('needle');
    const exclude = page.getByRole('textbox', { name: 'Files to exclude' });
    await exclude.fill('{dist');
    await expect(status).toContainText(
      'A “Files to include” or “Files to exclude” pattern is not valid.',
    );
    await expect(status.locator('[data-search-detail]')).toContainText('glob');
    await exclude.fill('dist');
    await input.fill('need(le|xx);');
    await expect(counts).toHaveText('1 result in 1 file');

    // Keyboard: ↓ into the results, ↓ to the line, ↵ opens the file at that line.
    await input.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    await expect(editorContent(page)).toContainText('return needle;');
    await expect(page.locator('.editor-status')).toContainText('Ln 3, Col 8');
  } finally {
    await vt.dispose();
  }
});
