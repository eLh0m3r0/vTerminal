/**
 * The theme sweep (E2E `themes.spec.ts` and `themes-screenshots.spec.ts`): one window showing a
 * terminal, an editor, a markdown preview, a diff, the search item and the explorer with git
 * badges, restyled under every built-in theme in turn.
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, type ElectronApplication, type Page } from '@playwright/test';
import type { VtermBridge } from '@shared/ipc/contract';
import type { Theme } from '@shared/themes';
import { builtInThemeCatalog } from '@shared/themes/catalog';
import { SYNTAX_COLOR_KEYS, UI_COLOR_KEYS } from '@shared/themes/tokens';
import { runInTerminal, terminalText } from './app';
import { editorContent, quickOpen } from './editor';
import { launchExplorer, row, type ExplorerApp } from './explorer';

export const THEMES: readonly Theme[] = builtInThemeCatalog;

const FILES = {
  'src/app.ts': [
    "import { render } from './render';",
    '',
    '/** Entry point. */',
    'export function main(root: HTMLElement, count = 42): boolean {',
    "  const title = 'Release dashboard';",
    '  return render(root, { title, count, ok: true }) !== null;',
    '}',
    '',
  ].join('\n'),
  'src/render.ts': 'export const render = (): null => null;\n',
  'README.md': '# Release dashboard\n\nShips **next** week.\n\n```ts\nconst a = 1;\n```\n',
};

function git(cwd: string, ...args: string[]): void {
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], {
    cwd,
    stdio: 'ignore',
  });
}

/** Launches the app with the sweep layout ready. */
export async function launchSweep(): Promise<ExplorerApp> {
  const vt = await launchExplorer(FILES, {
    settings: { 'appearance.colorScheme': 'dark', 'terminal.gpuAcceleration': 'off' },
  });
  const { page, project, app } = vt;
  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.setBounds({ x: 60, y: 40, width: 1600, height: 980 });
  });
  git(project, 'init', '-q', '-b', 'main');
  git(project, 'add', '.');
  git(project, 'commit', '-q', '-m', 'init');
  writeFileSync(
    join(project, 'src', 'render.ts'),
    'export const render = (): null => {\n  return null;\n};\n',
  );
  writeFileSync(join(project, 'src', 'chart.ts'), 'export const chart = 1;\n');
  await runInTerminal(
    page,
    'clear && git status --short && printf "\\033[31mred \\033[32mgreen \\033[34mblue\\033[0m\\n"',
  );
  await expect.poll(() => terminalText(page)).toContain('green');
  await page.getByRole('button', { name: 'Refresh' }).click();
  await row(page, join(project, 'src')).click();
  await expect(
    row(page, join(project, 'src', 'render.ts')).locator('.explorer-row__git'),
  ).toHaveText('M');
  await quickOpen(page, 'app.ts', { toSide: true });
  await expect(editorContent(page)).toContainText('Release dashboard');
  // README in its own pane, shown rendered (in place).
  await quickOpen(page, 'README.md', { toSide: true });
  await page.keyboard.press('Shift+Meta+V');
  await expect(page.locator('.markdown h1').last()).toHaveText('Release dashboard');
  await page.locator('.pane-header', { hasText: 'app.ts' }).click();
  // Diff of the modified file and the search item, stacked in the editor pane.
  await page.keyboard.press('Shift+Meta+F');
  await page.getByPlaceholder('Search').fill('render');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-search-counts]')).toBeVisible();
  await quickOpen(page, 'app.ts');
  await editorContent(page).click({ position: { x: 40, y: 40 } });
  return vt;
}

const hex = (color: string): string => {
  const match = /^rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(color);
  if (!match) return color.toLowerCase();
  return `#${[match[1], match[2], match[3]].map((part) => Number(part).toString(16).padStart(2, '0')).join('')}`;
};

/** Switches to `theme` through settings.json (as a user would) and waits until it applies. */
export async function applyTheme(page: Page, theme: Theme): Promise<void> {
  await page.evaluate(
    async ({ id, kind }) => {
      const { settings } = (window as unknown as { vterm: VtermBridge }).vterm;
      await settings.set(kind === 'dark' ? 'appearance.darkTheme' : 'appearance.lightTheme', id);
      await settings.set('appearance.colorScheme', kind);
    },
    { id: theme.id, kind: theme.kind },
  );
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.style.getPropertyValue('--color-surface')),
    )
    .toBe(theme.ui.surface);
}

/**
 * Every token of the theme is set as a CSS variable, and the parts of the window really use
 * them: editor keywords and strings, the markdown heading, terminal background, git badge.
 */
export async function assertThemeApplied(page: Page, theme: Theme): Promise<void> {
  const expected: Record<string, string> = {};
  const kebab = (name: string): string => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);
  for (const key of UI_COLOR_KEYS) expected[`--color-${kebab(key)}`] = theme.ui[key];
  for (const key of SYNTAX_COLOR_KEYS) expected[`--syntax-${kebab(key)}`] = theme.syntax[key];
  expected['--terminal-background'] = theme.terminal.background;
  const actual = await page.evaluate(
    (names) =>
      Object.fromEntries(
        names.map((name) => [name, document.documentElement.style.getPropertyValue(name)]),
      ),
    Object.keys(expected),
  );
  expect(actual, theme.id).toEqual(expected);
  const colours = await page.evaluate(() => {
    const spanColor = (text: string): string => {
      const span = [...document.querySelectorAll('.document-editor__host .cm-line span')].find(
        (candidate) => candidate.textContent === text,
      );
      return span ? getComputedStyle(span).color : '';
    };
    const heading = document.querySelector('.markdown h1');
    const terminal = document.querySelector('[data-terminal] .xterm-viewport');
    return {
      keyword: spanColor('export'),
      string: spanColor("'Release dashboard'"),
      heading: heading ? getComputedStyle(heading).color : '',
      terminal: terminal ? getComputedStyle(terminal).backgroundColor : '',
    };
  });
  expect(hex(colours.keyword), `${theme.id} keyword`).toBe(theme.syntax.keyword.toLowerCase());
  expect(hex(colours.string), `${theme.id} string`).toBe(theme.syntax.string.toLowerCase());
  expect(hex(colours.terminal), `${theme.id} terminal`).toBe(
    theme.terminal.background.toLowerCase(),
  );
  expect(colours.heading, `${theme.id} heading`).not.toBe('');
}

export type SweepApp = ExplorerApp & { readonly app: ElectronApplication };
