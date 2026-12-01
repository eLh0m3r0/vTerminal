/**
 * Generates the curated README images in docs/images/ (npm run screenshots, or
 * `VTERM_E2E_HIDDEN=1 npx playwright test --project=screenshots tests/e2e/readme-screenshots.spec.ts`
 * after `npm run build`): the workbench in dark and light, Markdown side by side with the
 * explorer, the usage popover, Settings and an SSH workspace — in English (README.md) and
 * Czech (README.cs.md). Fixture folders, a fixture HOME and synthetic usage data only; nothing
 * of the machine it runs on appears. Shots are taken at 1280 × 800 and scaled to 1600 px wide
 * with `sips` (macOS), so they stay sharp on a Retina screen; when ImageMagick is installed they
 * are reduced to a 256-colour palette without dithering (UI screenshots lose nothing visible and
 * about two thirds of their size).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { createHome, launchApp, repoRoot, runInTerminal, waitForPrompt } from './helpers/app';
import { addSshWorkspace, launchWithSsh } from './helpers/ssh';
import { startSshd } from './helpers/sshd';
import { createUsageHomes } from './helpers/usage';

const out = join(repoRoot, 'docs', 'images');
const WIDTH = 1280;
const HEIGHT = 800;

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', args, {
    cwd,
    stdio: 'ignore',
    env: {
      PATH: '/usr/bin:/bin',
      HOME: cwd,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'Dev',
      GIT_AUTHOR_EMAIL: 'dev@example.invalid',
      GIT_COMMITTER_NAME: 'Dev',
      GIT_COMMITTER_EMAIL: 'dev@example.invalid',
    },
  });
}

const README = [
  '# Release dashboard',
  '',
  'A small dashboard for the **2.4** release. Track the rollout in [docs/rollout.md](docs/rollout.md).',
  '',
  '## Checklist',
  '',
  '- [x] Feature flags reviewed',
  '- [x] Migration dry run on staging',
  '- [ ] Announce in the changelog',
  '',
  '## Usage',
  '',
  '```ts',
  "import { count } from './src/app';",
  '',
  "export const title = 'Release dashboard';",
  'export function summary(items: readonly string[]): string {',
  '  return `${count(items)} items ready`;',
  '}',
  '```',
  '',
  '| Stage | Status |',
  '| --- | --- |',
  '| Staging | done |',
  '| Production | 40 % |',
  '',
].join('\n');

const APP_TS = [
  "import { type Release } from './types';",
  '',
  'export function count(items: readonly string[]): number {',
  '  return items.length;',
  '}',
  '',
  'export function progress(release: Release): number {',
  '  const done = release.stages.filter((stage) => stage.done).length;',
  '  return Math.round((done / release.stages.length) * 100);',
  '}',
  '',
].join('\n');

/** A small git project; the last commits leave a change so the explorer shows git colours. */
function project(home: string, name: string): string {
  const dir = join(home, name);
  mkdirSync(join(dir, 'src', 'components'), { recursive: true });
  mkdirSync(join(dir, 'docs'), { recursive: true });
  const write = (path: string, text: string): void => writeFileSync(join(dir, path), text);
  write('README.md', README);
  write('package.json', '{ "name": "release-dashboard", "private": true }\n');
  write('tsconfig.json', '{ "compilerOptions": { "strict": true } }\n');
  write('docs/rollout.md', '# Rollout\n\n1. Staging\n2. Production\n');
  write('src/types.ts', 'export interface Release { stages: { done: boolean }[] }\n');
  write('src/app.ts', 'export const count = (items: string[]) => items.length;\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Project skeleton');
  write('src/app.ts', APP_TS);
  git(dir, 'commit', '-q', '-am', 'Release progress');
  write('src/components/Chart.tsx', 'export function Chart() {\n  return null;\n}\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-q', '-m', 'Chart component');
  git(dir, 'checkout', '-q', '-b', 'feature/rollout-chart');
  write('src/components/Chart.tsx', 'export function Chart() {\n  return "chart";\n}\n');
  write('docs/notes.md', '# Notes\n');
  return dir;
}

const pane = (id: string, item: object): object => ({
  type: 'pane',
  id: `p${id}`,
  items: [{ id: `i${id}`, ...item }],
  activeItemId: `i${id}`,
});
const terminal = (id: string, cwd: string): object =>
  pane(id, { type: 'terminal', props: { sessionId: `s${id}`, cwd } });
const editor = (id: string, path: string, view?: 'split'): object =>
  pane(id, { type: 'editor', props: { path, preview: false, ...(view ? { view } : {}) } });
const split = (id: string, direction: 'row' | 'column', children: object[]): object => ({
  type: 'split',
  id: `split${id}`,
  direction,
  sizes: children.map(() => 1 / children.length),
  children,
});

const OTHERS = ['customer-portal', 'payments-api', 'infrastructure', 'design-system'];

function stateWith(main: string, others: readonly string[]): string {
  const workbench = split('a', 'row', [
    split('al', 'column', [terminal('a1', main), terminal('a2', main)]),
    split('ar', 'column', [editor('a3', join(main, 'src', 'app.ts')), terminal('a4', main)]),
  ]);
  const markdown = editor('b1', join(main, 'README.md'), 'split');
  const tabs = [
    { id: 'ta', layout: workbench, activePaneId: 'pa1' },
    { id: 'tb', layout: markdown, activePaneId: 'pb1' },
    { id: 'tc', layout: terminal('c1', main), activePaneId: 'pc1' },
  ];
  const workspaces = [
    {
      id: 'w0',
      name: 'release-dashboard',
      color: 'blue',
      kind: 'local',
      root: main,
      tabs,
      activeTabId: 'ta',
      collapsed: false,
    },
    ...others.map((folder, index) => ({
      id: `w${index + 1}`,
      name: folder.split('/').pop(),
      color: ['green', 'purple', 'orange', 'pink'][index % 4],
      kind: 'local',
      root: folder,
      tabs: [
        { id: `t${index}`, layout: terminal(`o${index}`, folder), activePaneId: `po${index}` },
      ],
      activeTabId: `t${index}`,
      collapsed: true,
    })),
  ];
  return JSON.stringify({
    version: 2,
    workspaces,
    activeWorkspaceId: 'w0',
    leftSidebar: { width: 240, collapsed: false },
    rightSidebar: { width: 250, visible: true },
    window: { bounds: null, maximized: false, fullscreen: false },
    terminalZoom: 0,
  });
}

function writeLimits(home: string): void {
  mkdirSync(join(home, 'usage'), { recursive: true });
  const s = (ms: number): number => Math.round(ms / 1000);
  writeFileSync(
    join(home, 'usage', 'claude-limits.json'),
    JSON.stringify({
      captured_at: s(Date.now() - 60_000),
      rate_limits: {
        five_hour: { used_percentage: 46, resets_at: s(Date.now() + 2 * 3_600_000 + 10 * 60_000) },
        seven_day: { used_percentage: 31, resets_at: s(Date.now() + (3 * 24 + 5) * 3_600_000) },
      },
    }),
  );
}

/** A zsh prompt that shows the folder name only. */
function shortPrompt(home: string): void {
  writeFileSync(
    join(home, 'zdotdir', '.zshrc'),
    [
      "PS1='%F{blue}%1~%f %# '",
      'unsetopt PROMPT_SP',
      `HISTFILE=${join(home, 'zdotdir', 'h')}`,
      '',
    ].join('\n'),
  );
}

async function windowSize(app: ElectronApplication, page: Page): Promise<void> {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height);
    },
    { width: WIDTH, height: HEIGHT },
  );
  await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(WIDTH);
}

async function shot(page: Page, name: string): Promise<void> {
  await page.waitForTimeout(500);
  const path = join(out, `${name}.png`);
  await page.screenshot({ path });
  execFileSync('/usr/bin/sips', ['--resampleWidth', '1600', path], { stdio: 'ignore' });
  const quantise = ['-strip', '-dither', 'None', '-colors', '256'];
  const magick = spawnSync('magick', [
    path,
    ...quantise,
    '-define',
    'png:compression-level=9',
    path,
  ]);
  if (magick.error === undefined && magick.status !== 0)
    throw new Error(`magick failed: ${magick.stderr.toString()}`);
}

for (const language of ['en', 'cs'] as const) {
  test(`README images (${language})`, async () => {
    test.setTimeout(240_000);
    mkdirSync(out, { recursive: true });
    for (const scheme of ['dark', 'light'] as const) {
      // A fresh home per run: new sessions, no "reattached" markers over the terminals.
      const home = createHome();
      shortPrompt(home);
      const main = project(home, 'release-dashboard');
      const others = OTHERS.map((name) => {
        mkdirSync(join(home, name));
        return join(home, name);
      });
      const usage = createUsageHomes(join(home, 'agents'));
      writeLimits(home);
      const vt = await launchApp({
        home,
        stateFile: stateWith(main, others),
        env: { ...usage.env, HOME: home },
        settings: { 'appearance.colorScheme': scheme, language },
      });
      try {
        const { app, page } = vt;
        await windowSize(app, page);
        await waitForPrompt(page);
        await expect(page.locator('.cm-content').first()).toContainText('progress');
        await expect(page.locator('.usage-button [data-tool="claude"]')).toContainText('46', {
          timeout: 15_000,
        });
        await runInTerminal(page, 'clear; git log --oneline --graph --decorate', 0);
        await runInTerminal(page, 'clear; git status --short --branch', 1);
        await runInTerminal(page, 'clear; git diff --stat', 2);
        await page.locator('.xterm').first().click();
        const explorer = page.locator('.explorer');
        await explorer.getByText('src', { exact: true }).first().click();
        await explorer.getByText('app.ts', { exact: true }).first().click();
        await page.locator('.xterm').first().click();
        await shot(page, `workbench-${scheme}-${language}`);
        if (scheme === 'light') continue;

        await page.locator('.usage-button').click();
        await expect(page.locator('.usage')).toBeVisible();
        await shot(page, `usage-${language}`);
        await page.keyboard.press('Escape');

        await page.keyboard.press('Meta+2');
        await expect(page.locator('.markdown-scroll').first()).toContainText('Checklist');
        await explorer.getByText('docs', { exact: true }).first().click();
        await shot(page, `markdown-${language}`);

        await page.keyboard.press('Meta+,');
        await expect(page.locator('.settings')).toBeVisible();
        await page.locator('.settings__section[data-section="appearance"]').click();
        await shot(page, `settings-${language}`);
        await page.keyboard.press('Escape');
      } finally {
        await vt.dispose();
      }
    }
  });

  test(`README image: SSH workspace (${language})`, async () => {
    test.setTimeout(180_000);
    mkdirSync(out, { recursive: true });
    const sshd = await startSshd();
    const root = join(sshd.remoteRoot, 'api-server');
    for (const folder of ['src', 'deploy', 'migrations'])
      mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, 'README.md'), '# api-server\n');
    writeFileSync(
      join(root, 'docker-compose.yml'),
      [
        'services:',
        '  api:',
        '    build: .',
        '    ports:',
        '      - "8080:8080"',
        '    environment:',
        '      DATABASE_URL: postgres://api@db/api',
        '    depends_on: [db]',
        '  db:',
        '    image: postgres:17',
        '    volumes:',
        '      - db-data:/var/lib/postgresql/data',
        'volumes:',
        '  db-data: {}',
        '',
      ].join('\n'),
    );
    writeFileSync(join(root, 'src', 'server.ts'), 'export {};\n');
    // The dialog helper speaks English; the language is switched live afterwards.
    const settings = { version: 1, 'appearance.colorScheme': 'dark', language: 'en' };
    const vt = await launchWithSsh(sshd, { settings });
    try {
      const { app, page } = vt;
      await windowSize(app, page);
      await addSshWorkspace(page, 'vt-test', root);
      if (!(await page.locator('.explorer').isVisible())) await page.keyboard.press('Alt+Meta+B');
      await expect(page.locator('[data-ssh-gate="connected"]')).toBeVisible();
      if (language === 'cs') {
        const file = join(vt.home, 'settings.json');
        const current = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
        writeFileSync(file, JSON.stringify({ ...current, language }));
        await expect(page.locator('.explorer')).toContainText('Vzdálené složky');
      }
      await waitForPrompt(page);
      await runInTerminal(page, 'clear; ls -1p; uname -sm');
      await expect(page.locator('[data-ssh-gate="connected"]')).toBeVisible();
      const explorer = page.locator('.explorer');
      await explorer.getByText('src', { exact: true }).first().click();
      // Opened over SFTP, next to the terminal.
      await explorer.getByText('docker-compose.yml', { exact: true }).first().dblclick();
      await expect(page.locator('.cm-content').first()).toContainText('postgres:17');
      await shot(page, `ssh-${language}`);
    } finally {
      await vt.dispose();
      await sshd.stop();
    }
  });
}
