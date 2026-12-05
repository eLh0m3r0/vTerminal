import { mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import {
  launchApp,
  launchWithWorkspace,
  repoRoot,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';

test('OSC 52 may write the clipboard (when allowed) but never read it', async () => {
  // The default asks first (terminal-paste.spec.ts); here programs are allowed.
  const vt = await launchWithWorkspace({ settings: { 'terminal.clipboardWrite': 'allow' } });
  try {
    const { page, app } = vt;
    await app.evaluate(({ clipboard }) => clipboard.writeText('secret-clipboard'));
    await runInTerminal(page, "printf '\\033]52;c;%s\\a' $(printf osc52-text | base64)");
    await expect
      .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe('osc52-text');
    // A read request gets no answer: nothing of the clipboard reaches the shell.
    await app.evaluate(({ clipboard }) => clipboard.writeText('secret-clipboard'));
    await runInTerminal(page, "printf '\\033]52;c;?\\a'; echo asked");
    await expect.poll(() => terminalText(page)).toContain('\nasked');
    expect(await terminalText(page)).not.toContain(
      Buffer.from('secret-clipboard').toString('base64'),
    );
  } finally {
    await vt.dispose();
  }
});

test('⌘-click on a URL opens it in the default browser; a plain click does not', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { __vtOpened?: string[] }).__vtOpened = opened;
      (shell as unknown as { openExternal: (url: string) => Promise<void> }).openExternal = (
        url,
      ) => {
        opened.push(url);
        return Promise.resolve();
      };
    });
    await runInTerminal(page, 'echo https://example.com/docs');
    await expect.poll(() => terminalText(page)).toContain('\nhttps://example.com/docs');
    const row = page
      .locator('[data-terminal] .xterm-rows > div', { hasText: /^https:\/\/example/ })
      .first();
    const box = await row.boundingBox();
    if (!box) throw new Error('row not visible');
    const x = box.x + 40;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.click(x, y);
    await page.keyboard.down('Meta');
    await page.mouse.move(x + 2, y);
    await page.mouse.click(x + 2, y);
    await page.keyboard.up('Meta');
    await expect
      .poll(() => app.evaluate(() => (globalThis as { __vtOpened?: string[] }).__vtOpened))
      .toEqual(['https://example.com/docs']);
  } finally {
    await vt.dispose();
  }
});

test('"Open Folder…" adds a workspace through the folder picker', async () => {
  const vt = await launchApp();
  try {
    const { page, app } = vt;
    const folder = join(vt.home, 'picked');
    mkdirSync(folder);
    await app.evaluate(({ dialog }, path) => {
      (dialog as unknown as { showOpenDialog: () => Promise<unknown> }).showOpenDialog = () =>
        Promise.resolve({ canceled: false, filePaths: [path] });
    }, folder);
    await page.getByRole('button', { name: 'Open Folder…' }).click();
    await expect(page.locator('.sidebar-workspace__name')).toHaveText(['picked']);
    await waitForPrompt(page);
  } finally {
    await vt.dispose();
  }
});

test('"Follow System" switches between light and dark live', async () => {
  const vt = await launchWithWorkspace({ settings: { 'appearance.colorScheme': 'system' } });
  try {
    const { page, app } = vt;
    // Simulates the OS appearance changing (what themeSource "system" otherwise follows).
    await app.evaluate(({ nativeTheme }) => {
      nativeTheme.themeSource = 'dark';
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    const darkBackground = await page
      .locator('.terminal-item')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    await app.evaluate(({ nativeTheme }) => {
      nativeTheme.themeSource = 'light';
    });
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    const lightBackground = await page
      .locator('.terminal-item')
      .first()
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(lightBackground).not.toBe(darkBackground);
  } finally {
    await vt.dispose();
  }
});

test('the initial renderer chunk stays small and free of the lazily loaded libraries', () => {
  const renderer = join(repoRoot, 'out', 'renderer');
  const assets = join(renderer, 'assets');
  const files = readdirSync(assets);
  const entry = files.find((name) => /^index-.*\.js$/.test(name));
  if (!entry) throw new Error('no entry chunk; run the build first');
  const source = readFileSync(join(assets, entry), 'utf8');
  const kb = statSync(join(assets, entry)).size / 1024;
  console.log(`bundle: initial renderer JS ${Math.round(kb)} kB`);
  // 480 until saved commands (SPEC §4.2) needed their schema and dynamic commands at boot.
  expect(kb).toBeLessThan(484);
  // The terminal engine (xterm.js) is a chunk of its own that index.html preloads beside the
  // entry: fetched and compiled in parallel, not after the entry has run.
  const html = readFileSync(join(renderer, 'index.html'), 'utf8');
  const engine =
    /<link rel="modulepreload" crossorigin href="\.\/assets\/(controller-[^"]+\.js)">/.exec(
      html,
    )?.[1];
  if (!engine) throw new Error('index.html does not preload the terminal engine');
  const engineKb = statSync(join(assets, engine)).size / 1024;
  console.log(`bundle: terminal engine JS ${Math.round(engineKb)} kB (preloaded)`);
  expect(readFileSync(join(assets, engine), 'utf8')).toContain('xterm-helper-textarea');
  // Library-internal strings: a WebGL shader uniform, the search highlight class and xterm's
  // input element.
  for (const marker of [
    '@codemirror',
    'EditorView.theme',
    'pdfjs',
    'markdown-it',
    'DOMPurify',
    'u_projection',
    'xterm-find-result-decoration',
    'xterm-helper-textarea',
  ]) {
    expect(source.includes(marker), marker).toBe(false);
  }
  expect(files.some((name) => name.startsWith('addon-webgl-'))).toBe(true);
  expect(files.some((name) => name.startsWith('addon-search-'))).toBe(true);
});
