/**
 * Terminal compatibility helpers: the screen as the renderer shows it (DOM rows) and as the
 * daemon's headless terminal holds it (an attach snapshot replayed into a local headless xterm,
 * exactly what a reattaching window gets), plus a small terminal program the tests run in the
 * app's shell to see the bytes the terminal sends (mouse reports, pastes, cursor reports).
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal } from '@xterm/headless';
import { homeLayout } from '@shared/protocol/paths';
import type { SessionInfo } from '@shared/protocol/messages';
import { DaemonClient } from '../../../src/daemon/client';

/** Visible rows of the terminal of pane `index` (DOM renderer), trailing blanks trimmed per row. */
export async function terminalRows(page: Page, index = 0): Promise<string[]> {
  const rows = page.locator('[data-terminal] .xterm-rows').nth(index);
  return rows.evaluate((element) =>
    [...element.children].map((row) =>
      // xterm's DOM renderer uses no-break spaces for blank cells.
      row.textContent.replaceAll(String.fromCharCode(0xa0), ' ').trimEnd(),
    ),
  );
}

export interface TerminalGeometry {
  readonly cols: number;
  readonly rows: number;
  /** Page coordinates of the top left corner of the cell grid. */
  readonly left: number;
  readonly top: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
}

/**
 * The cell grid of the terminal of pane `index` as rendered. Rows are as wide as the grid, the
 * cell width is xterm's own character measurement (the app sets no letter spacing).
 */
export async function terminalGeometry(page: Page, index = 0): Promise<TerminalGeometry> {
  return page
    .locator('[data-terminal]')
    .nth(index)
    .evaluate((terminal) => {
      const rows = terminal.querySelector('.xterm-rows');
      const measure = terminal.querySelector('.xterm-char-measure-element');
      const row = rows?.firstElementChild;
      if (!rows || !measure || !row) throw new Error('terminal not rendered');
      const charWidth = measure.getBoundingClientRect().width / measure.textContent.length;
      const box = row.getBoundingClientRect();
      const cols = Math.round(box.width / charWidth);
      return {
        cols,
        rows: rows.children.length,
        left: box.left,
        top: box.top,
        cellWidth: box.width / cols,
        cellHeight: box.height,
      };
    });
}

/** Columns and rows of the terminal of pane `index` as rendered. */
export async function terminalSize(page: Page, index = 0): Promise<{ cols: number; rows: number }> {
  const { cols, rows } = await terminalGeometry(page, index);
  return { cols, rows };
}

export async function sessionIdOf(page: Page, index = 0): Promise<string> {
  const id = await page.locator('[data-terminal]').nth(index).getAttribute('data-terminal');
  if (!id) throw new Error(`pane ${index} has no terminal`);
  return id;
}

export interface DaemonScreen {
  /** Visible rows, trailing blanks trimmed per row (as `terminalRows`). */
  readonly rows: string[];
  /** Every line of the buffer, scrollback included, trimmed like `rows`. */
  readonly lines: string[];
  /** Characters of every cell of the visible rows ('' for the cell after a wide character). */
  readonly cells: string[][];
  readonly cols: number;
  readonly buffer: 'normal' | 'alternate';
  /** 0-based cursor position on the screen. */
  readonly cursor: { readonly x: number; readonly y: number };
  readonly mouseTracking: string;
  readonly bracketedPaste: boolean;
}

async function withDaemon<T>(home: string, fn: (client: DaemonClient) => Promise<T>): Promise<T> {
  const client = await DaemonClient.connect(homeLayout(home).socket, { clientName: 'e2e-probe' });
  try {
    return await fn(client);
  } finally {
    client.close();
  }
}

export function sessionInfo(home: string, id: string): Promise<SessionInfo> {
  return withDaemon(home, (client) => client.request('info', { id }));
}

/** Daemon RSS in bytes. */
export function daemonRss(home: string): Promise<number> {
  return withDaemon(home, async (client) => (await client.request('stats', {})).rss);
}

/**
 * The session's screen as a reattaching client sees it: a second connection attaches, the
 * snapshot is replayed into a headless xterm configured like the app's (Unicode 11 widths), and
 * the connection detaches again right away (so it never holds the session back).
 */
export function daemonScreen(home: string, id: string): Promise<DaemonScreen> {
  return withDaemon(home, async (client) => {
    const attach = await client.request('attach', { id });
    await client.request('detach', { id });
    const term = new Terminal({
      cols: attach.cols,
      rows: attach.rows,
      scrollback: 100_000,
      allowProposedApi: true,
    });
    try {
      term.loadAddon(new Unicode11Addon());
      term.unicode.activeVersion = '11';
      await new Promise<void>((resolve) => {
        term.write(attach.snapshot, resolve);
      });
      const buffer = term.buffer.active;
      const rows = Array.from(
        { length: attach.rows },
        (_, y) =>
          buffer
            .getLine(buffer.viewportY + y)
            ?.translateToString(true)
            .trimEnd() ?? '',
      );
      const lines = Array.from(
        { length: buffer.length },
        (_, y) => buffer.getLine(y)?.translateToString(true).trimEnd() ?? '',
      );
      const cells = Array.from({ length: attach.rows }, (_, y) => {
        const line = buffer.getLine(buffer.viewportY + y);
        return Array.from({ length: attach.cols }, (_, x) => line?.getCell(x)?.getChars() ?? '');
      });
      return {
        rows,
        lines,
        cells,
        cols: attach.cols,
        buffer: buffer.type,
        cursor: { x: buffer.cursorX, y: buffer.cursorY },
        mouseTracking: term.modes.mouseTrackingMode,
        bracketedPaste: term.modes.bracketedPasteMode,
      };
    } finally {
      term.dispose();
    }
  });
}

/**
 * A terminal program for the tests, run with the test runner's own Node binary:
 *
 * - `keys [mouse] [paste]`: raw mode; enables SGR mouse reporting (1000 + 1006) and/or bracketed
 *   paste, prints `READY`, then `GOT <JSON of the bytes>` for every input chunk. The key `x` turns
 *   both modes off (`OFF`), `q` turns them off and exits.
 * - `widths <file>`: prints each line of the file, asks the terminal for the cursor position
 *   (DSR 6) after it and finally prints `WIDTHS <JSON of the 1-based columns>`.
 * - `flood <stop file>`: streams varied lines (wrapping, colours, wide characters, emoji) as fast
 *   as the terminal takes them until the stop file exists, then prints a final marker block.
 */
const PROBE = String.raw`
const fs = require('node:fs');
const [mode, ...args] = process.argv.slice(2);
const out = (text) => process.stdout.write(text);

if (mode === 'keys') {
  const mouse = args.includes('mouse');
  const paste = args.includes('paste');
  const off = () => out('\x1b[?1006l\x1b[?1000l\x1b[?2004l');
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', (data) => {
    const text = data.toString('utf8');
    if (text === 'x') {
      off();
      out('OFF\r\n');
    } else if (text === 'q') {
      off();
      process.stdin.setRawMode(false);
      process.exit(0);
    } else {
      out('GOT ' + JSON.stringify(text) + '\r\n');
    }
  });
  out((mouse ? '\x1b[?1000h\x1b[?1006h' : '') + (paste ? '\x1b[?2004h' : '') + 'READY\r\n');
} else if (mode === 'widths') {
  const lines = fs.readFileSync(args[0], 'utf8').split('\n').filter((line) => line !== '');
  const columns = [];
  let pending = '';
  let resolveReply = null;
  process.stdin.setRawMode(true);
  process.stdin.resume();
  process.stdin.on('data', (data) => {
    pending += data.toString('latin1');
    const match = /\x1b\[(\d+);(\d+)R/.exec(pending);
    if (match && resolveReply) {
      pending = pending.slice(match.index + match[0].length);
      const resolve = resolveReply;
      resolveReply = null;
      resolve(Number(match[2]));
    }
  });
  const ask = () =>
    new Promise((resolve) => {
      resolveReply = resolve;
      out('\x1b[6n');
    });
  (async () => {
    for (const line of lines) {
      out(line);
      columns.push(await ask());
      out('\r\n');
    }
    out('WIDTHS ' + JSON.stringify(columns) + '\r\n');
    process.stdin.setRawMode(false);
    process.exit(0);
  })();
} else if (mode === 'flood') {
  const stopFile = args[0];
  const words = ['alpha', 'βeta', '漢字かな', '🙂', 'e\u0301', '\x1b[31mred\x1b[0m', '\x1b[1;44mbold\x1b[0m', 'wide全角'];
  let seed = 7;
  const next = () => (seed = (seed * 1103515245 + 12345) % 2147483648);
  let n = 0;
  const line = () => {
    n += 1;
    let text = 'L' + n + ':';
    const count = next() % 40;
    for (let i = 0; i < count; i++) text += ' ' + words[next() % words.length];
    return text + '\r\n';
  };
  const pump = () => {
    while (!fs.existsSync(stopFile)) {
      let chunk = '';
      for (let i = 0; i < 200; i++) chunk += line();
      if (!process.stdout.write(chunk)) {
        process.stdout.once('drain', pump);
        return;
      }
    }
    out('\x1b[0m\r\n+---------------------+\r\n| FINAL 漢字 🙂 BLOCK |\r\n+---------------------+\r\n');
    process.stdout.end(() => process.exit(0));
  };
  pump();
}
`;

/** Writes the probe program into `dir` and returns the shell command that runs it. */
export function installProbe(dir: string): (mode: string) => string {
  writeFileSync(join(dir, 'probe.cjs'), PROBE);
  return (mode) => `${process.execPath} probe.cjs ${mode}`;
}
