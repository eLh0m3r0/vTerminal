/**
 * SPEC §4: mouse reporting and bracketed paste reach programs exactly as xterm defines them. A
 * probe program in the app's shell turns the modes on and prints every input chunk it receives;
 * real Playwright mouse input and ⌘V (with the harness' in-memory clipboard) drive the terminal.
 */
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { launchWithWorkspace, runInTerminal, waitForPrompt } from './helpers/app';
import {
  daemonScreen,
  installProbe,
  sessionIdOf,
  terminalGeometry,
  terminalRows,
} from './helpers/terminal';

/** Everything the probe received so far, in order. */
async function received(page: Page): Promise<string> {
  return (await terminalRows(page))
    .filter((row) => row.startsWith('GOT '))
    .map((row) => JSON.parse(row.slice('GOT '.length)) as string)
    .join('');
}

async function rowWith(page: Page, text: string): Promise<number> {
  await expect.poll(async () => (await terminalRows(page)).indexOf(text)).toBeGreaterThan(-1);
  return (await terminalRows(page)).indexOf(text);
}

/** Page coordinates of the centre of a cell (0-based column and row). */
async function cellCentre(page: Page, col: number, row: number): Promise<{ x: number; y: number }> {
  const grid = await terminalGeometry(page);
  return {
    x: grid.left + (col + 0.5) * grid.cellWidth,
    y: grid.top + (row + 0.5) * grid.cellHeight,
  };
}

async function drag(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 5 });
  await page.mouse.up();
}

const selectionShown = (page: Page): Promise<number> =>
  page.locator('[data-terminal] .xterm-selection > div').count();

test('SGR mouse reports reach a program; turning the mode off restores selection', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app, home, project } = vt;
    const probe = installProbe(project);
    await runInTerminal(page, probe('keys mouse'));
    const ready = await rowWith(page, 'READY');
    expect((await daemonScreen(home, await sessionIdOf(page))).mouseTracking).toBe('vt200');

    // A click in column 10, row 5 (1-based, as SGR reports them): press and release.
    const cell = await cellCentre(page, 9, 4);
    await page.mouse.click(cell.x, cell.y);
    await expect.poll(() => received(page)).toBe('\x1b[<0;10;5M\x1b[<0;10;5m');
    // A drag is the program's too: reported, nothing selected.
    await drag(page, await cellCentre(page, 0, ready), await cellCentre(page, 4, ready));
    await expect
      .poll(() => received(page))
      .toBe(`\x1b[<0;10;5M\x1b[<0;10;5m\x1b[<0;1;${ready + 1}M\x1b[<0;5;${ready + 1}m`);
    expect(await selectionShown(page)).toBe(0);

    await page.keyboard.press('x');
    await rowWith(page, 'OFF');
    const before = await received(page);
    // From the middle of the first cell to the middle of the one after "READY".
    await drag(page, await cellCentre(page, 0, ready), await cellCentre(page, 5, ready));
    await expect.poll(() => selectionShown(page)).toBeGreaterThan(0);
    await page.keyboard.press('Meta+C');
    await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('READY');
    expect(await received(page)).toBe(before);

    await page.keyboard.press('q');
    await waitForPrompt(page);
    expect((await daemonScreen(home, await sessionIdOf(page))).mouseTracking).toBe('none');
  } finally {
    await vt.dispose();
  }
});

test('⌘V is bracketed only while the program asks for bracketed paste', async () => {
  const vt = await launchWithWorkspace();
  try {
    const { page, app, home, project } = vt;
    const probe = installProbe(project);
    await runInTerminal(page, probe('keys paste'));
    await rowWith(page, 'READY');
    expect((await daemonScreen(home, await sessionIdOf(page))).bracketedPaste).toBe(true);
    await app.evaluate(({ clipboard }) => clipboard.writeText('pasted ✓ text'));
    await page.keyboard.press('Meta+V');
    await expect.poll(() => received(page)).toBe('\x1b[200~pasted ✓ text\x1b[201~');

    await page.keyboard.press('x');
    await rowWith(page, 'OFF');
    await page.keyboard.press('Meta+V');
    await expect.poll(() => received(page)).toBe('\x1b[200~pasted ✓ text\x1b[201~pasted ✓ text');
    expect((await daemonScreen(home, await sessionIdOf(page))).bracketedPaste).toBe(false);
    await page.keyboard.press('q');
    await waitForPrompt(page);
  } finally {
    await vt.dispose();
  }
});
