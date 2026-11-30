/**
 * Review finding #8: pastes are counted and sanitised on every path, and programs set the
 * clipboard (OSC 52) only from the focused, visible terminal, size-capped, per the setting.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import {
  answerDialogs,
  dialogCalls,
  launchWithWorkspace,
  runInTerminal,
  terminalText,
  waitForPrompt,
} from './helpers/app';

const setClipboard = (app: ElectronApplication, text: string): Promise<void> =>
  app.evaluate(async ({ clipboard }, value) => {
    await clipboard.writeText(value);
  }, text);

const readClipboard = (app: ElectronApplication): Promise<string> =>
  app.evaluate(({ clipboard }) => clipboard.readText());

async function focusTerminal(page: Page): Promise<void> {
  await page.locator('[data-terminal] .xterm-helper-textarea').first().focus();
}

/** Runs a command and waits for its output: everything typed before it was handled. */
async function barrier(page: Page, marker: string): Promise<void> {
  await runInTerminal(page, `echo ${marker}-$((40+2))`);
  await expect.poll(() => terminalText(page)).toMatch(new RegExp(`^${marker}-42`, 'm'));
}

test('CR and CRLF pastes count their lines; a line ending in a break asks without bracketed paste', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    await answerDialogs(app, 1); // Cancel
    await focusTerminal(page);
    for (const [text, lines] of [
      ['echo a\recho b', 2],
      ['echo a\r\necho b\r\necho c', 3],
      ['echo a\necho b\n', 2],
    ] as const) {
      await setClipboard(app, text);
      const before = (await dialogCalls(app)).length;
      await page.keyboard.press('Meta+V');
      await expect.poll(async () => (await dialogCalls(app)).length).toBe(before + 1);
      const sheet = (await dialogCalls(app))[before];
      expect(sheet?.message).toBe('Paste multiple lines?');
      expect(sheet?.detail).toContain(`${lines} lines`);
    }
    await barrier(page, 'cancelled');
    expect(await terminalText(page)).not.toMatch(/^a$/m);

    // Without bracketed paste a single line ending in a line break would run at once.
    await runInTerminal(page, 'unset zle_bracketed_paste');
    await setClipboard(app, 'echo ran-$((1+1))\n');
    const before = (await dialogCalls(app)).length;
    await page.keyboard.press('Meta+V');
    await expect.poll(async () => (await dialogCalls(app)).length).toBe(before + 1);
    expect((await dialogCalls(app))[before]?.message).toBe('Paste and run?');
    await barrier(page, 'after');
    expect(await terminalText(page)).not.toMatch(/^ran-2$/m);
  } finally {
    await vt.dispose();
  }
});

test('control characters are stripped from pastes: nothing escapes bracketed paste', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app } = vt;
    await answerDialogs(app, 0);
    await focusTerminal(page);
    // ESC [201~ would end bracketed paste, ^C would clear the line, then the rest would run.
    await setClipboard(app, 'echo safe\u001b[201~\u0003echo INJ""ECTED\r');
    await page.keyboard.press('Meta+V');
    await expect.poll(() => terminalText(page)).toContain('echo safe[201~echo INJ""ECTED');
    expect(await dialogCalls(app)).toHaveLength(0);
    await page.keyboard.press('Control+U');
    await barrier(page, 'done');
    expect(await terminalText(page)).not.toMatch(/^INJECTED$/m);

    // Edit › Paste (a native paste event on xterm's textarea) goes through the same path. The
    // event is synthesised: a real one would read the machine's own clipboard.
    await focusTerminal(page);
    await page
      .locator('[data-terminal] .xterm-helper-textarea')
      .first()
      .evaluate((textarea) => {
        const data = new DataTransfer();
        data.setData('text/plain', 'echo menu\u0003\u001b[201~ok');
        textarea.dispatchEvent(
          new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
        );
      });
    await expect.poll(() => terminalText(page)).toContain('echo menu[201~ok');
    await page.keyboard.press('Control+U');
  } finally {
    await vt.dispose();
  }
});

test('OSC 52: asks by default, only the focused visible terminal, size-capped', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app, home, project } = vt;
    await setClipboard(app, 'original');
    await focusTerminal(page);
    // Default "ask": the sheet shows what would be copied; "Always Allow" allows from now on.
    await answerDialogs(app, 1);
    await runInTerminal(page, "printf '\\e]52;c;%s\\a' $(printf 'from-osc52' | base64)");
    await expect.poll(async () => (await dialogCalls(app)).length).toBe(1);
    expect((await dialogCalls(app))[0]?.detail).toContain('“from-osc52” (10 characters)');
    await expect.poll(() => readClipboard(app)).toBe('from-osc52');
    await expect
      .poll(
        () =>
          (
            JSON.parse(readFileSync(join(home, 'settings.json'), 'utf8')) as Record<string, unknown>
          )['terminal.clipboardWrite'],
      )
      .toBe('allow');

    // Over 1 MiB: dropped.
    await runInTerminal(
      page,
      "printf '\\e]52;c;%s\\a' $(head -c 1100000 /dev/zero | tr '\\0' a | base64)",
    );
    await barrier(page, 'big');
    expect(await readClipboard(app)).toBe('from-osc52');

    // A terminal that does not have the keyboard cannot set it (a hidden tab's neither: same
    // check). The other pane runs a command that waits for a file, then writes OSC 52.
    const go = join(project, 'go');
    await page.keyboard.press('Meta+D');
    await expect(page.locator('[data-terminal]')).toHaveCount(2);
    await waitForPrompt(page, 1);
    await runInTerminal(
      page,
      `while [ ! -e ${go} ]; do sleep 0.05; done; printf '\\e]52;c;%s\\a' $(printf unfocused | base64); echo unfocused-$((1+1))`,
      1,
    );
    await focusTerminal(page);
    await expect(page.locator('[data-terminal] .xterm-helper-textarea').first()).toBeFocused();
    writeFileSync(go, '');
    // Rendered means parsed: the OSC 52 before it has been handled.
    await expect.poll(() => terminalText(page, 1)).toMatch(/^unfocused-2/m);
    expect(await readClipboard(app)).toBe('from-osc52');
    expect(await dialogCalls(app)).toHaveLength(1);
  } finally {
    await vt.dispose();
  }
});
