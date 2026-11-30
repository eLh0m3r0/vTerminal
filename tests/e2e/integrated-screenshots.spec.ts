/**
 * Generates docs/screenshots/integrated/*.png (npm run screenshots): the merged app as a whole —
 * a local workspace with terminal, editor and markdown preview side by side and the explorer
 * showing git badges, and an SSH workspace against the throw-away sshd with its remote
 * explorer, terminal and a remote file open; plus the workbench around them: agent indicators
 * with the attention list, the command palette, Settings with the theme gallery, and the
 * explorer with the sidebars swapped — in dark and light.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { installFakeAgents } from './helpers/agents';
import { createHome, repoRoot, runInTerminal, terminalText, waitForPrompt } from './helpers/app';
import { editorContent, quickOpen } from './helpers/editor';
import { launchExplorer, row } from './helpers/explorer';
import { addSshWorkspace, expectNoSshProcesses, launchWithSsh } from './helpers/ssh';
import { startSshd } from './helpers/sshd';

const out = join(repoRoot, 'docs', 'screenshots', 'integrated');

const FILES = {
  'src/app.ts': [
    "import { render } from './render';",
    '',
    '/** Entry point: renders the dashboard into the page. */',
    'export function main(root: HTMLElement): void {',
    "  const title = 'Release dashboard';",
    '  render(root, { title, items: [] });',
    '}',
    '',
  ].join('\n'),
  'src/render.ts': 'export function render(): void {}\n',
  'src/styles.css': 'body { margin: 0; }\n',
  'docs/notes.md': '# notes\n',
  'README.md': [
    '# Release dashboard',
    '',
    'A small tool that shows **what ships next** and who reviews it.',
    '',
    '## Getting started',
    '',
    '1. Install the dependencies',
    '2. Run the dev server',
    '',
    '```ts',
    "main(document.getElementById('app')!);",
    '```',
    '',
    '> Everything runs locally; nothing is sent anywhere.',
    '',
  ].join('\n'),
  'package.json': '{ "name": "dashboard" }\n',
  '.gitignore': 'dist/\n',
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
  test(`local workspace in ${scheme} mode`, async () => {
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
        BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 40, width: 1680, height: 1000 });
      });
      git(project, 'init', '-q', '-b', 'main');
      git(project, 'add', '.');
      git(project, 'commit', '-q', '-m', 'init');
      writeFileSync(join(project, 'src', 'render.ts'), 'export function render(): void {\n}\n');
      writeFileSync(join(project, 'src', 'chart.ts'), 'export const chart = 1;\n');
      await runInTerminal(page, 'clear && git status --short && git log --oneline');
      await expect.poll(() => terminalText(page)).toContain('init');
      await page.getByRole('button', { name: 'Refresh' }).click();
      await row(page, join(project, 'src')).click();
      await expect(
        row(page, join(project, 'src', 'render.ts')).locator('.explorer-row__git'),
      ).toHaveText('M');

      await quickOpen(page, 'app.ts', { toSide: true });
      await expect(editorContent(page)).toContainText('Release dashboard');
      await quickOpen(page, 'README.md');
      await page.keyboard.press('Shift+Meta+V');
      await expect(page.locator('.markdown h1').last()).toHaveText('Release dashboard');
      // Back to the TypeScript file in the middle pane, cursor inside the function.
      await quickOpen(page, 'app.ts');
      // Click near the start of a line: a click at the centre of the wide content would make
      // Playwright scroll it horizontally into view first.
      await editorContent(page).click({ position: { x: 60, y: 110 } });
      await row(page, join(project, 'src', 'app.ts')).click();
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(out, `local-${scheme}.png`) });
    } finally {
      await vt.dispose();
    }
  });

  test(`SSH workspace in ${scheme} mode`, async () => {
    mkdirSync(out, { recursive: true });
    const sshd = await startSshd();
    const vt = await launchWithSsh(sshd, {
      settings: { 'appearance.colorScheme': scheme, 'terminal.gpuAcceleration': 'off' },
    });
    try {
      const { page, app } = vt;
      for (const [relative, content] of Object.entries(FILES)) {
        const path = join(sshd.remoteRoot, relative);
        mkdirSync(join(path, '..'), { recursive: true });
        writeFileSync(path, content);
      }
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 40, width: 1680, height: 1000 });
      });
      await addSshWorkspace(page, 'vt-test', sshd.remoteRoot);
      await expect.poll(() => terminalText(page), { timeout: 15_000 }).toContain('remote:');
      if (!(await page.locator('.right-sidebar').isVisible()))
        await page.keyboard.press('Alt+Meta+B');
      await expect(page.locator('[data-ssh-gate="connected"] .explorer-tree')).toBeVisible();
      await runInTerminal(page, 'clear && uname -sm && ls');
      await expect.poll(() => terminalText(page)).toContain('README.md');
      await row(page, join(sshd.remoteRoot, 'src')).click();
      await row(page, join(sshd.remoteRoot, 'src', 'app.ts')).dblclick();
      await expect(editorContent(page)).toContainText('Release dashboard');
      await page.waitForTimeout(600);
      await page.screenshot({ path: join(out, `ssh-${scheme}.png`) });
    } finally {
      await vt.dispose();
      await sshd.stop();
      await expectNoSshProcesses(vt.home);
    }
  });

  test(`workbench: agents, palette, settings, swapped sidebars in ${scheme} mode`, async () => {
    mkdirSync(out, { recursive: true });
    const home = createHome();
    const project = join(home, 'project');
    const vt = await launchExplorer(FILES, {
      home,
      settings: {
        'appearance.colorScheme': scheme,
        'terminal.gpuAcceleration': 'off',
        'agents.waitingAfterSeconds': 2,
        'notifications.enabled': false,
      },
    });
    try {
      const { page, app } = vt;
      await app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows()[0]?.setBounds({ x: 80, y: 40, width: 1680, height: 1000 });
      });
      const shot = (name: string): Promise<Buffer> =>
        page.screenshot({ path: join(out, `${name}-${scheme}.png`) });

      // Agent indicators: one waiting by heuristic, one asking for permission (protocol).
      const agents = installFakeAgents(home);
      await runInTerminal(page, `clear; ${agents.command('codex', 'heuristic')}`);
      await page.keyboard.press('Meta+D');
      await waitForPrompt(page, 1);
      await runInTerminal(page, `clear; ${agents.command('claude', 'protocol')}`, 1);
      await expect(page.locator('.pane[data-agent-state="waiting"]')).toHaveCount(2, {
        timeout: 20_000,
      });
      await page.locator('.attention-button--status').click();
      await expect(page.locator('.attention')).toBeVisible();
      await page.waitForTimeout(300);
      await shot('agents');
      await page.keyboard.press('Escape');

      await page.keyboard.press('Shift+Meta+P');
      await expect(page.getByRole('dialog')).toBeVisible();
      await page.keyboard.type('split');
      await expect(page.locator('.palette__option').first()).toContainText('Split');
      await page.waitForTimeout(200);
      await shot('palette');
      await page.keyboard.press('Escape');

      // Settings › Appearance: the theme gallery.
      await page.keyboard.press('Meta+,');
      await expect(page.locator('.settings')).toBeVisible();
      await page.locator('.settings__section[data-section="appearance"]').click();
      await expect(page.locator('.theme-card').first()).toBeVisible();
      await page.waitForTimeout(300);
      await shot('settings-themes');
      await page.keyboard.press('Escape');

      // Workspaces on the right: the explorer moves to the left, its header intact.
      await page.evaluate(async () => {
        const bridge = (
          window as unknown as {
            vterm: { settings: { set: (k: string, v: unknown) => Promise<unknown> } };
          }
        ).vterm;
        await bridge.settings.set('appearance.workspacesSide', 'right');
      });
      await row(page, join(project, 'src')).click();
      await expect(row(page, join(project, 'src', 'app.ts'))).toBeVisible();
      await page.waitForTimeout(500);
      await shot('sidebars-swapped');
    } finally {
      await vt.dispose();
    }
  });
}
