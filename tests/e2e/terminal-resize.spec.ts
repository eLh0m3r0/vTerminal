/**
 * Resizing the window and the pane over and over while a program floods the terminal (wrapping
 * lines, colours, wide characters, emoji) must not corrupt the screen: once the output ends the
 * rendered screen equals the daemon's (what a reattaching window gets) and the final marker block
 * renders intact.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './helpers/test';
import { launchWithWorkspace, menuCommand, runInTerminal, waitForPrompt } from './helpers/app';
import {
  daemonScreen,
  installProbe,
  sessionIdOf,
  sessionInfo,
  terminalGeometry,
  terminalRows,
  terminalSize,
} from './helpers/terminal';

/**
 * Window sizes and toggles of the left sidebar (which narrows the pane; only above 900 px is it
 * part of the layout), each changing the terminal's size.
 */
const STEPS: readonly ({ width: number; height: number } | 'sidebar')[] = [
  { width: 1250, height: 500 },
  'sidebar',
  { width: 960, height: 780 },
  'sidebar',
  { width: 760, height: 700 },
  { width: 1100, height: 820 },
  'sidebar',
  { width: 820, height: 450 },
  { width: 1320, height: 700 },
  'sidebar',
  { width: 980, height: 840 },
  { width: 1180, height: 640 },
];

const BLOCK = ['+---------------------+', '| FINAL 漢字 🙂 BLOCK |', '+---------------------+'];

test('resizing during heavy output leaves the same screen in the window and the daemon', async () => {
  test.setTimeout(120_000);
  const vt = await launchWithWorkspace();
  try {
    const { page, app, home, project } = vt;
    const probe = installProbe(project);
    const stop = join(project, 'stop');
    const id = await sessionIdOf(page);
    const prompt = (await terminalRows(page))[0] ?? '';
    await runInTerminal(page, probe(`flood ${stop}`));
    await expect
      .poll(async () => (await terminalRows(page)).some((row) => /^L\d+:/.test(row)))
      .toBe(true);

    for (const step of STEPS) {
      const before = await terminalSize(page);
      if (step === 'sidebar') await menuCommand(app, 'view.toggleLeftSidebar');
      else
        await app.evaluate(({ BrowserWindow }, size) => {
          BrowserWindow.getAllWindows()[0]?.setSize(size.width, size.height);
        }, step);
      await expect.poll(() => terminalSize(page), JSON.stringify(step)).not.toEqual(before);
    }
    // Stop right after the last resize: output from before and after it is still in flight to the
    // window and parsed by the daemon at its own pace, so both resize at different points of the
    // stream — the result must still be the same.
    writeFileSync(stop, '');
    const size = await terminalSize(page);
    await expect
      .poll(async () => (await terminalRows(page)).includes(BLOCK[1] ?? ''), { timeout: 30_000 })
      .toBe(true);
    await waitForPrompt(page);
    const rows = await terminalRows(page);
    const last = rows.findLastIndex((row) => row !== '');
    expect(rows.slice(last - 4, last + 1)).toEqual(['', ...BLOCK, prompt]);
    expect(await terminalSize(page)).toEqual(size);
    await expect
      .poll(async () => {
        const info = await sessionInfo(home, id);
        return { cols: info.cols, rows: info.rows };
      })
      .toEqual(size);
    const daemon = await daemonScreen(home, id);
    expect(daemon.cols).toBe(size.cols);
    expect(daemon.rows).toEqual(rows);

    // The output around the last resizes, now just above the screen, is the daemon's too: scroll
    // the window up and find the page it shows in the daemon's buffer. (How much history each
    // keeps may differ: xterm.js trims reflowed scrollback, and the window and the daemon resize
    // at different points of the stream.)
    const grid = await terminalGeometry(page);
    await page.mouse.move(grid.left + grid.cellWidth * 4, grid.top + grid.cellHeight * 4);
    await page.mouse.wheel(0, -grid.cellHeight * size.rows * 2);
    await expect.poll(() => terminalRows(page)).not.toEqual(rows);
    const history = await terminalRows(page);
    const at = daemon.lines.findIndex((_, i) =>
      history.every((row, j) => daemon.lines[i + j] === row),
    );
    expect(at, 'the page above the screen in the daemon buffer').toBeGreaterThanOrEqual(0);
    expect(at).toBeLessThan(daemon.lines.length - size.rows);
  } finally {
    await vt.dispose();
  }
});
