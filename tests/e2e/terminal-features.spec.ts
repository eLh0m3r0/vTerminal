import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import {
  answerDialogs,
  dialogCalls,
  launchWithWorkspace,
  metaClickTerminalText,
  paneCount,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';

test('find in terminal highlights matches and steps through them', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    await runInTerminal(page, 'for i in 1 2 3; do echo needle-$i; done');
    await expect.poll(() => terminalText(page)).toContain('needle-3');
    await page.keyboard.press('Meta+F');
    const input = page.getByRole('search').getByPlaceholder('Find');
    await expect(input).toBeFocused();
    // Typed key by key: each keystroke searches while the addon is still loading.
    await page.keyboard.type('needle');
    // The command line itself also contains "needle": 4 matches, and exactly 4 highlights
    // (stale highlights of "n", "ne", … would show up as extra decorations).
    await expect(page.locator('.find-bar__status')).toHaveText(/\d of 4/);
    const highlighted = (): Promise<number> =>
      page
        .locator('[data-terminal] .xterm-find-result-decoration')
        .evaluateAll(
          (elements) =>
            new Set(elements.map((e) => `${e.style.top}|${e.style.left}|${e.style.width}`)).size,
        );
    await expect.poll(highlighted).toBe(4);
    await page.keyboard.press('Enter');
    const first = await page.locator('.find-bar__status').textContent();
    await page.keyboard.press('Meta+G');
    await expect(page.locator('.find-bar__status')).not.toHaveText(first ?? '');
    await page.getByRole('button', { name: 'Match case' }).click();
    await input.fill('NEEDLE');
    await expect(page.locator('.find-bar__status')).toHaveText('No results');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('search')).toHaveCount(0);
  } finally {
    await vt.dispose();
  }
});

test('prompt navigation, clear and font zoom', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    // Marks come from the live stream: on a loaded machine the very first prompt can be printed
    // before the terminal attached, i.e. arrive in the snapshot, which carries no marks (a known
    // limitation). The prompt navigated to here is therefore one printed live.
    await waitForPrompt(page);
    await runInTerminal(page, 'true');
    await expect.poll(() => terminalText(page)).toMatch(/% true\n[^\n]*% *$/m);
    // Produce more output than fits, then jump between prompts.
    await runInTerminal(page, 'seq 1 200');
    await waitForPrompt(page);
    await runInTerminal(page, 'echo last');
    await waitForPrompt(page);
    const firstRow = async (): Promise<string> => (await terminalText(page)).split('\n')[0] ?? '';
    // ⌘↑ scrolls the prompt where `seq` was typed to the top of the viewport.
    await page.keyboard.press('Meta+ArrowUp');
    await expect.poll(firstRow).toContain('% seq 1 200');
    // ⌘↓ moves to the next prompt; it lies on the last screen, so the view ends at the bottom.
    await page.keyboard.press('Meta+ArrowDown');
    await expect.poll(() => terminalText(page)).toContain('% echo last');
    expect(await firstRow()).not.toContain('% seq 1 200');
    await waitForPrompt(page);
    await runInTerminal(page, 'echo visible-$((1+1))');
    await expect.poll(() => terminalText(page)).toContain('visible-2');
    await page.keyboard.press('Meta+K');
    await expect.poll(() => terminalText(page)).not.toContain('visible-2');

    const fontSize = (): Promise<string> =>
      page
        .locator('[data-terminal] .xterm-rows')
        .first()
        .evaluate((el) => getComputedStyle(el).fontSize);
    const base = await fontSize();
    await page.keyboard.press('Meta+=');
    await page.keyboard.press('Meta+=');
    await expect.poll(fontSize).toBe(`${parseFloat(base) + 2}px`);
    await page.keyboard.press('Meta+-');
    await expect.poll(fontSize).toBe(`${parseFloat(base) + 1}px`);
    await page.keyboard.press('Meta+0');
    await expect.poll(fontSize).toBe(base);
  } finally {
    await vt.dispose();
  }
});

test('exited process shows its status with restart and close', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    await runInTerminal(page, 'exit 3');
    const overlay = page.locator('.exit-overlay');
    await expect(overlay).toContainText('Process exited with code 3');
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    await page.keyboard.press('Enter');
    await expect(overlay).toHaveCount(0);
    await waitForPrompt(page);
    await runInTerminal(page, 'exit');
    await expect(overlay).toContainText('code 0');
    await overlay.getByRole('button', { name: /Close/ }).click();
    await expect.poll(() => paneCount(page)).toBe(0);
  } finally {
    await vt.dispose();
  }
});

test('auto-close on clean exit when enabled', async () => {
  const vt = await launchWithWorkspace({ settings: { 'terminal.closeOnCleanExit': true } });
  try {
    await vt.page.keyboard.press('Meta+D');
    await waitForPrompt(vt.page, 1);
    await runInTerminal(vt.page, 'exit', 1);
    await expect.poll(() => paneCount(vt.page)).toBe(1);
  } finally {
    await vt.dispose();
  }
});

test('WebGL renders only visible terminals and falls back to DOM on context loss', async () => {
  // With WebGL the text is not in the DOM, so the prompt is not awaited by reading rows.
  const vt = await launchWithWorkspace({
    settings: { 'terminal.gpuAcceleration': 'auto' },
    waitForPrompt: false,
  });
  try {
    const { page } = vt;
    const renderer = (index: number): Promise<string | null> =>
      page.locator('[data-terminal]').nth(index).getAttribute('data-renderer');
    await expect.poll(() => renderer(0)).toBe('webgl');
    // A second tab hides the first terminal: its WebGL context is released.
    const firstSession = await page
      .locator('[data-terminal]')
      .first()
      .getAttribute('data-terminal');
    await page.keyboard.press('Meta+T');
    await expect(page.locator('.tab')).toHaveCount(2);
    await expect.poll(() => page.locator(`[data-terminal="${firstSession}"]`).count()).toBe(0);
    await expect.poll(() => renderer(0)).toBe('webgl');
    await page.keyboard.press('Meta+1');
    await expect
      .poll(() => page.locator(`[data-terminal="${firstSession}"]`).getAttribute('data-renderer'))
      .toBe('webgl');
    // Lose the GPU context: the terminal keeps working on the DOM renderer.
    const lost = await page
      .locator('[data-terminal]')
      .first()
      .evaluate((terminal) => {
        // xterm also has 2D canvases (link layer, glyph atlas); only the WebGL one has a webgl2 context.
        for (const canvas of terminal.querySelectorAll('canvas')) {
          const extension = canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context');
          if (extension) {
            extension.loseContext();
            return true;
          }
        }
        return false;
      });
    expect(lost).toBe(true);
    await expect.poll(() => renderer(0)).toBe('dom');
    await runInTerminal(page, 'echo dom-$((3*3))');
    await expect.poll(() => terminalText(page)).toContain('dom-9');
  } finally {
    await vt.dispose();
  }
});

test('multi-line paste asks first; copy writes the selection to the clipboard', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    await app.evaluate(({ clipboard }) => clipboard.writeText('echo one\necho two\n'));
    await answerDialogs(app, 1); // "Cancel"
    await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
    await page.keyboard.press('Meta+V');
    await expect.poll(async () => (await dialogCalls(app)).length).toBe(1);
    expect((await dialogCalls(app))[0]?.message).toBe('Paste multiple lines?');
    expect(await terminalText(page)).not.toContain('echo one');
    await answerDialogs(app, 0); // "Paste"
    await page.keyboard.press('Meta+V');
    // Bracketed paste: zsh inserts both lines into the editing buffer without running them.
    await expect.poll(() => terminalText(page)).toContain('echo two');
    expect(await terminalText(page)).not.toMatch(/\none\n/);
    await page.keyboard.press('Enter');
    await expect.poll(() => terminalText(page)).toMatch(/\none\n/);
    await expect.poll(() => terminalText(page)).toMatch(/\ntwo\n/);

    await page.keyboard.press('Meta+A');
    await page.keyboard.press('Meta+C');
    await expect
      .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
      .toContain('echo two');
  } finally {
    await vt.dispose();
  }
});

test('⌘-click on a file path opens it in an editor pane next to the terminal', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    writeFileSync(join(vt.project, 'notes.md'), '# hi\n');
    await runInTerminal(page, 'echo see notes.md:12:3 for details');
    await expect.poll(() => terminalText(page)).toContain('see notes.md:12:3');
    await metaClickTerminalText(page, /^see notes/, 6);
    await expect.poll(() => paneCount(page)).toBe(2);
    // Line 12 of a two-line file ("# hi\n"): the editor clamps to the last line.
    await expect(page.locator('.document-editor__host .cm-content')).toHaveText('# hi');
    await expect(page.locator('.editor-status')).toContainText('Ln 2, Col 1');
    await expect(page.locator('.pane').nth(1).locator('.pane-header__title')).toHaveText(
      'notes.md',
    );
  } finally {
    await vt.dispose();
  }
});

test('a huge output flood keeps the UI responsive and ⌃C stops it quickly', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    await runInTerminal(
      page,
      'yes 0123456789abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqrstuvwxyz',
    );
    await page.waitForTimeout(1500); // let the flood run against the flow control
    // The renderer still answers promptly while the flood runs.
    const started = Date.now();
    await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
    expect(Date.now() - started).toBeLessThan(500);
    const before = Date.now();
    await page.keyboard.press('Control+C');
    await waitForPrompt(page);
    const latency = Date.now() - before;
    console.log(`flood: ^C → prompt ${latency} ms`);
    expect(latency).toBeLessThan(1500);
    const metrics = await app.evaluate(({ app: electronApp }) =>
      electronApp.getAppMetrics().reduce((sum, metric) => sum + metric.memory.workingSetSize, 0),
    );
    console.log(`flood: app working set ${Math.round(metrics / 1024)} MB`);
    expect(metrics / 1024).toBeLessThan(1024);
  } finally {
    await vt.dispose();
  }
});

test('hovering a link shows where it really goes (OSC 8 text can say anything)', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page } = vt;
    // Shell: printf 'go \e]8;;https://example.com/real-target\e\\docs.example.org\e]8;;\e\\ end\n'
    await runInTerminal(
      page,
      "printf 'go \\e]8;;https://example.com/real-target\\e\\\\docs.example.org\\e]8;;\\e\\\\ end\\n'",
    );
    await expect.poll(() => terminalText(page)).toMatch(/^go docs\.example\.org end/m);
    const tip = page.locator('.terminal-link-target');
    const line = page.locator('[data-terminal] .xterm-rows > div', { hasText: /^go docs/ }).last();
    const box = await line.boundingBox();
    if (!box) throw new Error('row not visible');
    const cell =
      box.width /
      (await page
        .locator('[data-terminal] .xterm-rows > div')
        .first()
        .evaluate((element) => element.textContent.length));
    await page.mouse.move(box.x + cell * 6.5, box.y + box.height / 2);
    await page.mouse.move(box.x + cell * 7.5, box.y + box.height / 2);
    await expect(tip).toBeVisible();
    await expect(tip.locator('.terminal-link-target__url')).toHaveText(
      'https://example.com/real-target',
    );
    await expect(tip.locator('.terminal-link-target__hint')).toHaveText('⌘-click to open');
    await page.mouse.move(box.x + cell * 40, box.y + box.height / 2);
    await expect(tip).toBeHidden();
  } finally {
    await vt.dispose();
  }
});
