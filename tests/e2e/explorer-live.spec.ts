import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { createHome, launchApp, runInTerminal } from './helpers/app';
import { dragFiles, launchExplorer, row, stageFiles } from './helpers/explorer';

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

test('git: decorations and branch badge follow file edits; ignored files are dimmed', async () => {
  const home = createHome();
  const project = join(home, 'project');
  const files = { 'src/app.ts': 'one\n', 'README.md': '# r\n', '.gitignore': 'build/\n' };
  const vt = await launchExplorer(files, { home, waitForPrompt: false });
  try {
    const { page } = vt;
    git(project, 'init', '-q', '-b', 'trunk');
    git(project, 'add', '.');
    git(project, 'commit', '-q', '-m', 'init');
    await page.locator('[aria-label="Refresh"]').click();
    // Branch name in the explorer and the status bar (the workspace list shows none by default);
    // clean = no dirty dot.
    const badges = page.locator('.git-badge');
    await expect(badges).toHaveCount(2);
    await expect(page.locator('.sidebar-workspace .git-badge')).toHaveCount(0);
    await expect(badges.first()).toContainText('trunk');
    await expect(page.locator('.git-badge[data-dirty]')).toHaveCount(0);

    // Edit a file outside the app: M badge on it, a dot on its folder, dirty marker.
    writeFileSync(join(project, 'src', 'app.ts'), 'two\n');
    const src = row(page, join(project, 'src'));
    await expect(src).toHaveAttribute('data-git', 'modified');
    await expect(src.locator('.explorer-row__git--nested')).toBeVisible();
    await src.click();
    const app = row(page, join(project, 'src', 'app.ts'));
    await expect(app).toHaveAttribute('data-git', 'modified');
    await expect(app.locator('.explorer-row__git')).toHaveText('M');
    await expect(app).toHaveAttribute('aria-label', 'app.ts, Modified');
    await expect(page.locator('.git-badge[data-dirty]')).toHaveCount(2);
    // Opt-in: the workspace list shows a compact branch + dirty mark too.
    await page.evaluate(() =>
      (
        window as unknown as {
          vterm: { settings: { set: (k: string, v: unknown) => Promise<unknown> } };
        }
      ).vterm.settings.set('appearance.workspaceBranch', true),
    );
    await expect(page.locator('.sidebar-workspace .git-badge[data-dirty]')).toBeVisible();
    await expect(page.locator('.git-badge[data-dirty]')).toHaveCount(3);

    // New file: untracked (U); ignored folder: dimmed.
    writeFileSync(join(project, 'new.ts'), '');
    await expect(row(page, join(project, 'new.ts')).locator('.explorer-row__git')).toHaveText('U');
    execFileSync('mkdir', ['-p', join(project, 'build')]);
    writeFileSync(join(project, 'build', 'out.js'), '');
    await expect(row(page, join(project, 'build'))).toHaveClass(/explorer-row--ignored/);
  } finally {
    await vt.dispose();
  }
});

test('follow terminal folder: the active terminal’s cwd is revealed and highlighted', async () => {
  const vt = await launchExplorer({ 'src/deep/nested/file.ts': '' });
  try {
    const { page, project } = vt;
    await runInTerminal(page, 'cd src/deep/nested');
    const nested = row(page, join(project, 'src', 'deep', 'nested'));
    await expect(nested).toHaveClass(/explorer-row--cwd/);
    await expect(nested).toHaveAttribute('title', /Working directory of the active terminal/);
    await expect(row(page, join(project, 'src'))).toHaveAttribute('aria-expanded', 'true');
    // Never steals focus from the terminal.
    await expect(page.locator('[data-terminal] .xterm-helper-textarea')).toBeFocused();
    await runInTerminal(page, 'cd /');
    await expect(page.locator('.explorer-row--cwd')).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('SSH workspaces: the explorer waits for a connection; local files dropped on a pane give a hint', async () => {
  const home = createHome();
  const state = {
    version: 1,
    workspaces: [
      {
        id: 'ws1',
        name: 'remote',
        color: 'blue',
        kind: 'ssh',
        root: '/srv/app',
        sshHost: 'example',
        tabs: [
          {
            id: 't1',
            layout: {
              type: 'pane',
              id: 'p1',
              items: [{ id: 'i1', type: 'editor', props: { path: '/srv/app/x', preview: false } }],
              activeItemId: 'i1',
            },
            activePaneId: 'p1',
          },
        ],
        activeTabId: 't1',
        collapsed: false,
      },
    ],
    activeWorkspaceId: 'ws1',
    leftSidebar: { width: 248, collapsed: false },
    rightSidebar: { width: 280, visible: true },
    window: { bounds: null, maximized: false, fullscreen: false },
    terminalZoom: 0,
  };
  const vt = await launchApp({ home, stateFile: JSON.stringify(state) });
  try {
    const { page } = vt;
    // No master connection: the explorer offers Connect instead of a tree.
    await expect(page.locator('[data-ssh-gate="disconnected"]')).toBeVisible();
    await expect(
      page.locator('[data-ssh-gate]').getByRole('button', { name: 'Connect' }),
    ).toBeVisible();
    await expect(page.locator('.explorer-tree')).toHaveCount(0);
    const local = join(home, 'local.txt');
    writeFileSync(local, '');
    await stageFiles(page, [local]);
    await dragFiles(page, page.locator('.pane').first(), { drop: false });
    await expect(page.locator('.ssh-drop-hint')).toHaveText(
      'The files of this workspace are on example. Drop files on the file explorer to upload them there.',
    );
    await dragFiles(page, page.locator('.pane').first());
    await expect(page.locator('.ssh-drop-hint')).toHaveCount(0);
    // Nothing was opened from the local path.
    await expect(page.locator('.pane-header', { hasText: 'local.txt' })).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('Czech: explorer texts and plurals are localised', async () => {
  const home = createHome();
  const vt = await launchExplorer(
    { 'a.txt': '', 'b.txt': '', 'c.txt': '' },
    { home, settings: { language: 'cs' }, waitForPrompt: false },
  );
  try {
    const { page, project } = vt;
    await expect(page.locator('.right-sidebar__title')).toHaveText('Průzkumník');
    await expect(page.locator('.explorer-filter__input')).toHaveAttribute('placeholder', 'Filtr');
    await row(page, join(project, 'a.txt')).click();
    await row(page, join(project, 'c.txt')).click({ modifiers: ['Shift'] });
    await page.keyboard.press('Meta+Backspace');
    await expect(page.locator('.toast').last()).toHaveText(/3 položky jsou v koši\./);
  } finally {
    await vt.dispose();
  }
});

test('long copies show progress and can be cancelled; finished items stay', async () => {
  const files: Record<string, string> = {};
  const big = 'x'.repeat(64 * 1024);
  for (let i = 0; i < 1500; i += 1) files[`many/f${String(i).padStart(4, '0')}.bin`] = big;
  const vt = await launchExplorer(files, { waitForPrompt: false });
  try {
    const { page, project } = vt;
    await row(page, join(project, 'many')).click();
    await page.keyboard.press('Meta+C');
    await vt.tree.focus();
    await page.keyboard.press('Meta+V'); // copy next to itself → "many copy"
    const job = page.locator('.explorer-job');
    await expect(job).toBeVisible();
    await expect(job.getByRole('progressbar')).toBeVisible();
    // Review 5, Q10: the progress row has a place of its own — never over the filter field.
    const filter = await page.locator('.explorer-filter').boundingBox();
    const jobBox = await job.boundingBox();
    if (!filter || !jobBox) throw new Error('not visible');
    expect(jobBox.y).toBeGreaterThanOrEqual(filter.y + filter.height);
    await job.getByRole('button', { name: 'Cancel' }).click();
    await expect(job).toHaveCount(0);
    await expect(page.locator('.toast').last()).toContainText('Cancelled');
    // A cancelled folder copy leaves nothing half-copied behind.
    await expect(row(page, join(project, 'many copy'))).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});
