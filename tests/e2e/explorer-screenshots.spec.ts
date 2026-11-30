/**
 * Generates docs/screenshots/M2a/*.png (npm run screenshots): the explorer with git
 * decorations, symlinks, the cwd highlight, a drag in progress, inline rename validation and a
 * running copy job, in dark and light.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { createHome, repoRoot, runInTerminal } from './helpers/app';
import { dragFiles, launchExplorer, row, stageFiles } from './helpers/explorer';

const out = join(repoRoot, 'docs', 'screenshots', 'M2a');

const FILES = {
  'src/app.ts': 'export {};\n',
  'src/components/Button.tsx': 'x\n',
  'src/components/Dialog.tsx': 'x\n',
  'src/components/Toolbar.tsx': 'x\n',
  'src/lib/format.ts': 'x\n',
  'src/lib/paths.ts': 'x\n',
  'docs/guide.md': '# guide\n',
  'tests/app.test.ts': 'x\n',
  '.gitignore': 'dist/\n',
  'dist/bundle.js': 'x\n',
  '.env.example': 'A=1\n',
  'package.json': '{}\n',
  'README.md': '# readme\n',
  'tsconfig.json': '{}\n',
};

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: {
      PATH: '/usr/bin:/bin',
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 't',
      GIT_AUTHOR_EMAIL: 't@example.invalid',
      GIT_COMMITTER_NAME: 't',
      GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
  });
}

for (const scheme of ['dark', 'light'] as const) {
  test(`explorer in ${scheme} mode`, async () => {
    mkdirSync(out, { recursive: true });
    const home = createHome();
    const project = join(home, 'project');
    const vt = await launchExplorer(FILES, {
      home,
      settings: { 'appearance.colorScheme': scheme, 'terminal.gpuAcceleration': 'off' },
    });
    try {
      const { page, app } = vt;
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 60, width: 1440, height: 900 });
      });
      git(project, 'init', '-q', '-b', 'main');
      git(project, 'add', '.');
      git(project, 'commit', '-q', '-m', 'init');
      writeFileSync(join(project, 'src', 'app.ts'), 'export const x = 1;\n');
      writeFileSync(join(project, 'src', 'components', 'Menu.tsx'), 'x\n');
      symlinkSync('src/lib', join(project, 'lib-link'));
      symlinkSync('gone', join(project, 'broken-link'));
      await page.getByRole('button', { name: 'Refresh' }).click();
      await row(page, join(project, 'src')).click();
      await row(page, join(project, 'src', 'components')).click();
      await row(page, join(project, 'dist')).click();
      await runInTerminal(page, 'cd src/components && clear && git status --short');
      await expect(row(page, join(project, 'src', 'components'))).toHaveClass(/explorer-row--cwd/);
      await row(page, join(project, 'src', 'components', 'Button.tsx')).click();
      await row(page, join(project, 'src', 'components', 'Dialog.tsx')).click({
        modifiers: ['Meta'],
      });
      // The terminal pane active again: its folder is highlighted in the tree.
      await page.locator('.pane').first().click();
      await expect(row(page, join(project, 'src', 'components'))).toHaveClass(/explorer-row--cwd/);
      await page.waitForTimeout(500);
      await page.screenshot({ path: join(out, `explorer-${scheme}.png`) });
      await vt.tree.focus();

      // A drag in progress: two files over a folder.
      await stageFiles(page, [join(project, 'README.md')]);
      await dragFiles(page, row(page, join(project, 'src', 'lib')), {
        dragStartFrom: row(page, join(project, 'src', 'components', 'Button.tsx')),
        drop: false,
        hoverMs: 150,
      });
      await page.screenshot({ path: join(out, `drag-${scheme}.png`) });
      await page.waitForTimeout(600);

      // Refused drop: a folder onto its own child.
      await dragFiles(page, row(page, join(project, 'src', 'lib')), {
        dragStartFrom: row(page, join(project, 'src')),
        drop: false,
        hoverMs: 150,
      });
      await page.screenshot({ path: join(out, `drag-refused-${scheme}.png`) });
      await page.waitForTimeout(600);

      // Inline rename with a validation message.
      await row(page, join(project, 'README.md')).click();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Meta+A');
      await page.keyboard.type('package.json');
      await page.waitForTimeout(200);
      await page.screenshot({ path: join(out, `rename-${scheme}.png`) });
      await page.keyboard.press('Escape');
    } finally {
      await vt.dispose();
    }
  });
}
