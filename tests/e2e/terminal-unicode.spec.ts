/**
 * SPEC §4: wide characters, emoji and combining marks take the cells xterm.js with the Unicode 11
 * width tables (which the app loads) gives them, and every party agrees: the renderer's xterm
 * (asked with a cursor position report, which only the attached window answers), the cells the
 * DOM renderer actually draws, the daemon's headless terminal (what a reattaching window gets)
 * and the window after a real reattach (quit, relaunch).
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { type Page } from '@playwright/test';
import { expect, test } from './helpers/test';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal } from '@xterm/headless';
import { launchApp, launchWithWorkspace, runInTerminal, waitForPrompt } from './helpers/app';
import {
  daemonScreen,
  installProbe,
  sessionIdOf,
  terminalGeometry,
  terminalRows,
} from './helpers/terminal';

/** Each line ends with the marker `|`; the probe asks for the cursor column right after it. */
const LINES: readonly { readonly text: string; readonly column?: number }[] = [
  // Hand-checked cell counts where Unicode leaves no doubt (1-based column after the marker).
  { text: 'cjk 漢字テスト|', column: 4 + 10 + 1 + 1 },
  { text: 'hangul 한국어|', column: 7 + 6 + 1 + 1 },
  { text: 'emoji 🙂🚀|', column: 6 + 4 + 1 + 1 },
  { text: 'comb e\u0301a\u0308o\u0302|', column: 5 + 3 + 1 + 1 },
  { text: 'fullwidth ＡＢ|', column: 10 + 4 + 1 + 1 },
  // Sequences whose width is the width tables' call (xterm.js: no grapheme clustering, so a ZWJ
  // family is its members side by side and VS16 does not widen); all parties must still agree.
  { text: 'zwj 👨\u200d👩\u200d👧|' },
  { text: 'vs16 ❤\ufe0f ☺\ufe0f|' },
  { text: 'skin 👍🏽|' },
  { text: 'flag 🇨🇿|' },
  { text: 'mix a漢🙂e\u0301👍🏽ｗ|' },
];

/** Columns after each line according to xterm.js's own Unicode 11 tables. */
async function referenceColumns(): Promise<number[]> {
  const term = new Terminal({ cols: 200, rows: 5, allowProposedApi: true });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  const columns: number[] = [];
  for (const { text } of LINES) {
    await new Promise<void>((resolve) => {
      term.write(`\r\n${text}`, resolve);
    });
    columns.push(term.buffer.active.cursorX + 1);
  }
  term.dispose();
  return columns;
}

/** Where the DOM renderer draws the marker of each probe line, in cells from the row start. */
async function drawnMarkerColumns(page: Page): Promise<number[]> {
  const { cellWidth } = await terminalGeometry(page);
  const labels = LINES.map(({ text }) => text.split(' ')[0] ?? '');
  return page
    .locator('[data-terminal] .xterm-rows')
    .first()
    .evaluate(
      (rows, { labels: wanted, cell }) =>
        wanted.map((label) => {
          const row = [...rows.children].find((candidate) =>
            candidate.textContent.startsWith(`${label} `),
          );
          if (!row) return -1;
          const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
          for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const offset = node.textContent?.indexOf('|') ?? -1;
            if (offset < 0) continue;
            const range = document.createRange();
            range.setStart(node, offset);
            range.setEnd(node, offset + 1);
            return (range.getBoundingClientRect().left - row.getBoundingClientRect().left) / cell;
          }
          return -1;
        }),
      { labels, cell: cellWidth },
    );
}

test('wide, emoji and combining characters occupy the same cells everywhere', async () => {
  const vt = await launchWithWorkspace();
  let relaunched: Awaited<ReturnType<typeof launchApp>> | null = null;
  try {
    const { page, home, project } = vt;
    const probe = installProbe(project);
    writeFileSync(join(project, 'widths.txt'), `${LINES.map(({ text }) => text).join('\n')}\n`);
    await runInTerminal(page, `${probe('widths widths.txt')}`);
    await expect.poll(async () => (await terminalRows(page)).join('\n')).toMatch(/^WIDTHS \[/m);
    await waitForPrompt(page);
    const report = (await terminalRows(page)).find((row) => row.startsWith('WIDTHS '));
    const rendererColumns = JSON.parse(report?.slice('WIDTHS '.length) ?? '[]') as number[];

    // The renderer's xterm agrees with the width tables and with the hand-checked counts.
    const reference = await referenceColumns();
    console.log(`unicode: columns after each line ${JSON.stringify(reference)}`);
    expect(rendererColumns).toEqual(reference);
    LINES.forEach(({ column }, i) => {
      if (column !== undefined) expect(rendererColumns[i]).toBe(column);
    });

    // The DOM renderer draws each marker in the cell left of the reported cursor column.
    const drawn = await drawnMarkerColumns(page);
    drawn.forEach((x, i) => {
      expect(Math.abs(x - ((reference[i] ?? 0) - 2)), `marker of line ${i}`).toBeLessThan(0.3);
    });

    // The daemon's screen is the live screen, cell for cell.
    const id = await sessionIdOf(page);
    const live = await terminalRows(page);
    const daemon = await daemonScreen(home, id);
    expect(daemon.rows).toEqual(live);
    LINES.forEach(({ text }, i) => {
      const y = daemon.rows.findIndex((row) => row.startsWith(`${text.split(' ')[0] ?? ''} `));
      expect(daemon.cells[y]?.indexOf('|'), `daemon marker of line ${i}`).toBe(
        (reference[i] ?? 0) - 2,
      );
    });

    // A real reattach: quit (the session keeps running) and relaunch.
    await vt.quit();
    relaunched = await launchApp({ home });
    const again = relaunched.page;
    await expect.poll(() => terminalRows(again), { timeout: 15_000 }).toEqual(live);
    const redrawn = await drawnMarkerColumns(again);
    redrawn.forEach((x, i) => {
      expect(Math.abs(x - ((reference[i] ?? 0) - 2)), `reattached marker ${i}`).toBeLessThan(0.3);
    });
  } finally {
    if (relaunched) await relaunched.dispose();
    else await vt.dispose();
  }
});
