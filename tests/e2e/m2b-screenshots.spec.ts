/**
 * docs/screenshots/m2b/*.png (npm run screenshots): editor, markdown preview, diff, search,
 * quick open, image and PDF viewers in dark and light. Run on demand, not part of `npm run e2e`.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { launchWithWorkspace, menuCommand, repoRoot } from './helpers/app';
import { editorContent, quickOpen } from './helpers/editor';
import { pdf, png } from './helpers/fixtures';

const out = join(repoRoot, 'docs', 'screenshots', 'm2b');

const SOURCE = `import { readFile } from 'node:fs/promises';

/** Counts the words of a file, ignoring markdown punctuation. */
export async function wordCount(path: string): Promise<number> {
  const text = await readFile(path, 'utf8');
  const words = text
    .replace(/[#*_\`>-]/g, ' ')
    .split(/\\s+/)
    .filter((word) => word.length > 0);
  return words.length; // 42 for the README
}

export const VERSION = '1.2.0';
`;

const README = `# vTerminal notes

A **terminal workspace** with editors, previews and diffs in one split layout.

## Checklist

- [x] Open files with ⌘P
- [x] Search the workspace with ⇧⌘F
- [ ] Ship it

| Shortcut | Action |
|---|---|
| ⌘S | Save |
| ⇧⌘V | Markdown preview |

\`\`\`ts
const greeting: string = 'hello';
console.log(greeting.length);
\`\`\`

> Remote images are never loaded: ![tracker](https://example.com/pixel.png)

![diagram](diagram.png)
`;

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

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(out, name) });
}

for (const scheme of ['dark', 'light'] as const) {
  test(`editor track in ${scheme} mode`, async () => {
    test.setTimeout(120_000);
    mkdirSync(out, { recursive: true });
    const vt = await launchWithWorkspace({
      settings: { 'appearance.colorScheme': scheme, 'terminal.gpuAcceleration': 'off' },
    });
    try {
      const { page, app, project } = vt;
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 60, width: 1440, height: 900 });
      });
      mkdirSync(join(project, 'src'));
      writeFileSync(join(project, 'src', 'count.ts'), SOURCE);
      writeFileSync(join(project, 'README.md'), README);
      writeFileSync(join(project, 'diagram.png'), png(240, 120));
      writeFileSync(join(project, 'manual.pdf'), pdf(['vTerminal manual', 'Chapter 2']));
      git(project, 'init', '-q');
      git(project, 'add', '.');
      git(project, 'commit', '-q', '-m', 'init');
      writeFileSync(
        join(project, 'src', 'count.ts'),
        SOURCE.replace("'1.2.0'", "'1.3.0'").replace('// 42 for the README', '// counted words'),
      );

      // Editor with a dirty buffer, the status bar and the find panel.
      await quickOpen(page, 'count.ts');
      await editorContent(page).click({ position: { x: 200, y: 30 } });
      await page.keyboard.press('Meta+ArrowDown');
      await page.keyboard.type('\nexport const unsaved = true;');
      await page.keyboard.press('Meta+F');
      await page.keyboard.type('words');
      await shot(page, `editor-${scheme}.png`);
      await page.keyboard.press('Escape');

      // Conflict banner.
      writeFileSync(join(project, 'src', 'count.ts'), `${SOURCE}// changed elsewhere\n`);
      await expect(page.locator('.item-banner')).toBeVisible();
      await shot(page, `conflict-${scheme}.png`);
      await page.locator('.item-banner').getByRole('button', { name: 'Reload' }).click();

      // Diff against HEAD.
      await menuCommand(app, 'editor.openChanges');
      await expect(page.locator('.diff-view .cm-mergeView')).toBeVisible();
      await shot(page, `diff-${scheme}.png`);
      await page.locator('.diff-view').getByRole('radio', { name: 'Unified' }).click();
      await shot(page, `diff-unified-${scheme}.png`);

      // Markdown preview side by side.
      await page.keyboard.press('Meta+T');
      await quickOpen(page, 'README.md');
      await page.keyboard.press('Shift+Meta+V');
      // Keep terminal | preview: close the plain README editor.
      await page.locator('.pane-header__title', { hasText: /^README\.md$/ }).click();
      await page.keyboard.press('Meta+W');
      await page.getByRole('radio', { name: 'Side by Side' }).click();
      await expect(page.locator('.markdown h1')).toBeVisible();
      await shot(page, `markdown-${scheme}.png`);

      // Search.
      await page.keyboard.press('Meta+T');
      await page.keyboard.press('Shift+Meta+F');
      await page.getByRole('textbox', { name: 'Search', exact: true }).fill('words');
      await expect(page.locator('[data-search-counts]')).toBeVisible();
      await page.getByRole('button', { name: 'Show filters' }).click();
      await shot(page, `search-${scheme}.png`);

      // Quick open.
      await page.keyboard.press('Meta+P');
      await page.getByRole('combobox', { name: 'Quick open' }).fill('rdm');
      await expect(page.locator('.palette__option').first()).toBeVisible();
      await shot(page, `quickopen-${scheme}.png`);
      await page.keyboard.press('Escape');

      // Image and PDF.
      await page.keyboard.press('Meta+T');
      await quickOpen(page, 'diagram.png');
      await expect(page.locator('[data-image-size]')).toBeVisible();
      await shot(page, `image-${scheme}.png`);
      await quickOpen(page, 'manual.pdf');
      await expect(page.locator('.pdf-view__page')).toHaveCount(2);
      await shot(page, `pdf-${scheme}.png`);
    } finally {
      await vt.dispose();
    }
  });
}

test('Czech UI of the editor track', async () => {
  mkdirSync(out, { recursive: true });
  const vt = await launchWithWorkspace({
    settings: { language: 'cs', 'terminal.gpuAcceleration': 'off' },
  });
  try {
    const { page, app, project } = vt;
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 60, width: 1440, height: 900 });
    });
    writeFileSync(join(project, 'poznámky.md'), '# Poznámky\n\nŽluťoučký kůň.\n');
    await page.keyboard.press('Meta+P');
    await expect(page.getByRole('combobox', { name: 'Rychlé otevření' })).toBeVisible();
    await page.keyboard.press('Escape');
    await page.keyboard.press('Shift+Meta+F');
    await page.getByRole('textbox', { name: 'Hledat', exact: true }).fill('kůň');
    await expect(page.locator('[data-search-counts]')).toHaveText('1 výsledek v 1 souboru');
    await shot(page, 'search-cs.png');
  } finally {
    await vt.dispose();
  }
});
