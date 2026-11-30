/**
 * The daemon's serialiser must reproduce the terminal exactly: attach snapshots are replayed into
 * the renderer's xterm, disk snapshots after a reboot. Random output goes into terminal A, A's
 * snapshot into a fresh terminal B, and the two are compared cell by cell — characters, colours,
 * attributes, underline styles and colours, hyperlinks, wrapped lines — together with the cursor,
 * the saved cursor, scroll region, tab stops, character sets and every mode.
 */
import { SerializeAddon } from '@xterm/addon-serialize';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal, type IBuffer } from '@xterm/headless';
import { afterEach, describe, expect, it } from 'vitest';
import { serializeIncrementally } from '../../../src/daemon/serialize';

const terminals: Terminal[] = [];
afterEach(() => {
  for (const term of terminals.splice(0)) term.dispose();
});

function terminal(cols: number, rows: number, scrollback = 1000): Terminal {
  // The title stack as the daemon keeps it (window options of vtermd's terminals).
  const term = new Terminal({
    cols,
    rows,
    scrollback,
    allowProposedApi: true,
    windowOptions: { pushTitle: true, popTitle: true },
  });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  terminals.push(term);
  return term;
}

const write = (term: Terminal, data: string): Promise<void> =>
  new Promise((resolve) => {
    term.write(data, resolve);
  });

/** Deterministic pseudo-random numbers (mulberry32). */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (r: () => number, n: number): number => Math.floor(r() * n);

/** Output of programs: text and the escape sequences full-screen programs use. */
const PIECES: readonly ((r: () => number) => string)[] = [
  (r) => `\x1b[38;2;${int(r, 256)};${int(r, 256)};${int(r, 256)}m`,
  (r) => `\x1b[48;2;${int(r, 256)};${int(r, 256)};${int(r, 256)}m`,
  (r) => `\x1b[38;5;${int(r, 256)}m`,
  (r) => `\x1b[${40 + int(r, 8)}m`,
  (r) => `\x1b[${[1, 2, 3, 5, 7, 8, 9, 53][int(r, 8)] ?? 1}m`,
  (r) => `\x1b[4:${int(r, 6)}m`,
  (r) => `\x1b[58:2::${int(r, 256)}:${int(r, 256)}:${int(r, 256)}m`,
  (r) => `\x1b[58:5:${int(r, 256)}m`,
  () => '\x1b[59m',
  () => '\x1b[0m',
  (r) => 'word '.repeat(1 + int(r, 12)),
  () => '中文字符',
  () => '😀👍🏽',
  () => '\r\n',
  () => '\r\n',
  (r) => 'x'.repeat(int(r, 120)),
  (r) => `\x1b[${1 + int(r, 30)};${1 + int(r, 90)}H`,
  (r) => `\x1b[${1 + int(r, 5)}C`,
  (r) => `\x1b[${1 + int(r, 6)}X`,
  () => '\x1b[K',
  () => '\x1b[41m    \x1b[0m',
  (r) => `\x1b[${1 + int(r, 10)};${11 + int(r, 15)}r`,
  () => '\x1b[r',
  (r) => (r() < 0.5 ? '\x1b[?6h' : '\x1b[?6l'),
  (r) => (r() < 0.5 ? '\x1b[?25l' : '\x1b[?25h'),
  (r) => `\x1b[${int(r, 7)} q`,
  (r) => `\x1b[?${[9, 1000, 1002, 1003][int(r, 4)] ?? 1000}h`,
  (r) => `\x1b[?${[1006, 1016][int(r, 2)] ?? 1006}${r() < 0.7 ? 'h' : 'l'}`,
  (r) => `\x1b[?${[1, 2004, 1004, 45][int(r, 4)] ?? 1}${r() < 0.5 ? 'h' : 'l'}`,
  (r) => (r() < 0.5 ? '\x1b=' : '\x1b>'),
  (r) => (r() < 0.5 ? '\x1b[4h' : '\x1b[4l'),
  (r) => (r() < 0.5 ? '\x1b[?7l' : '\x1b[?7h'),
  (r) => `\x1b${['(', ')'][int(r, 2)] ?? '('}${['0', 'B', 'A'][int(r, 3)] ?? 'B'}`,
  (r) => (r() < 0.5 ? '\x0e' : '\x0f'),
  () => 'lqqk',
  () => '\x1b7',
  () => '\x1b8',
  () => '\x1bH',
  (r) => (r() < 0.3 ? '\x1b[3g' : '\x1b[g'),
  () => '\t',
  (r) => `\x1b]8;${r() < 0.5 ? `id=l${int(r, 3)}` : ''};https://example.com/${int(r, 5)}\x1b\\`,
  () => '\x1b]8;;\x1b\\',
  (r) => (r() < 0.5 ? '\x1b[?1049h' : '\x1b[?1049l'),
  () => '\x1bM',
  (r) => `\x1b[${1 + int(r, 3)}S`,
  // Pending wrap: text up to the last column (the cursor stays there until the next character).
  (r) => `\x1b[${1 + int(r, 30)};200H${'e'.repeat(1 + int(r, 3))}`,
  (r) => `\x1b[${1 + int(r, 30)};199H中`,
  // LNM (line feed also returns), titles and the title stack (CSI 22 t / 23 t).
  (r) => (r() < 0.5 ? '\x1b[20h' : '\x1b[20l'),
  (r) => `\x1b]${r() < 0.5 ? 0 : 2};title ${int(r, 9)}\x07`,
  (r) => (r() < 0.6 ? '\x1b[22;0t' : '\x1b[23;0t'),
];

function noise(seed: number, length: number): string {
  const r = random(seed);
  let out = '';
  for (let i = 0; i < length; i += 1) {
    const piece = PIECES[int(r, PIECES.length)];
    if (piece) out += piece(r);
  }
  return out;
}

interface Internals {
  _core: {
    _inputHandler: {
      _curAttrData: unknown;
      _windowTitle: string;
      _windowTitleStack: string[];
      _bufferService: { buffers: { normal: InternalBuffer; alt: InternalBuffer } };
      _coreService: {
        isCursorHidden: boolean;
        decPrivateModes: { cursorStyle?: string; cursorBlink?: boolean };
      };
      _coreMouseService: { activeEncoding: string; activeProtocol: string };
      _charsetService: { glevel: number; _charsets: unknown[]; charset: unknown };
      _oscLinkService: { getLinkData(id: number): { uri: string; id?: string } | undefined };
    };
  };
}
interface InternalBuffer {
  x: number;
  y: number;
  ybase: number;
  scrollTop: number;
  scrollBottom: number;
  savedX: number;
  savedY: number;
  savedCurAttrData: unknown;
  savedCharset: unknown;
  tabs: Record<number, boolean | undefined>;
}
interface CellInternals {
  fg: number;
  bg: number;
  extended: { underlineStyle: number; underlineColor: number; urlId: number };
  hasExtendedAttrs(): number;
  getUnderlineStyle(): number;
}

const charsetName = (charset: unknown): string => {
  const map = charset as Record<string, string> | undefined;
  if (!map) return 'B';
  if (map.q === '─') return '0';
  if (map['#'] === '£') return 'A';
  return 'other';
};

/** Underline colour; unset and "same as the text" (mode 0) are the same thing. */
const underlineColour = (cell: CellInternals, pending = false): number => {
  // A colour on a cell without an underline is invisible.
  if (!pending && cell.getUnderlineStyle() === 0) return -1;
  const colour = cell.hasExtendedAttrs() || pending ? cell.extended.underlineColor : -1;
  const mode = colour & 0x3000000;
  if (colour === -1 || mode === 0) return -1;
  // Only the bits the mode uses (xterm.js keeps stale ones).
  return mode | (colour & (mode === 0x3000000 ? 0xffffff : 0xff));
};

type Attributed = CellInternals & {
  getFgColorMode(): number;
  getFgColor(): number;
  getBgColorMode(): number;
  getBgColor(): number;
  isBold(): number;
  isItalic(): number;
  isDim(): number;
  isBlink(): number;
  isInverse(): number;
  isInvisible(): number;
  isStrikethrough(): number;
  isOverline(): number;
};

/** What a cell or attribute set looks like (stale bits xterm.js keeps internally ignored). */
const attributes = (data: unknown, pending = false): string => {
  const a = data as Attributed;
  return JSON.stringify([
    a.getFgColorMode(),
    a.getFgColor(),
    a.getBgColorMode(),
    a.getBgColor(),
    [a.isBold(), a.isItalic(), a.isDim(), a.isBlink(), a.isInverse(), a.isInvisible()],
    [a.isStrikethrough(), a.isOverline()],
    a.getUnderlineStyle(),
    underlineColour(a, pending),
  ]);
};

/**
 * `pending`: lines whose cursor (or saved cursor) waits past the last column. A snapshot gets
 * there by printing that column's character again; an empty one becomes a space — the same to
 * the eye, so a space and an empty cell are the same there.
 */
function cells(
  term: Terminal,
  buffer: IBuffer,
  pending: ReadonlySet<number> = new Set(),
): string[][] {
  const links = (term as unknown as Internals)._core._inputHandler._oscLinkService;
  const out: string[][] = [];
  const cell = buffer.getNullCell();
  for (let y = 0; y < buffer.length; y += 1) {
    const line = buffer.getLine(y);
    if (!line) continue;
    // The first row has no row above it to continue (only scrollback trimming leaves that).
    const row = [line.isWrapped && y > 0 ? 'wrapped' : 'starts'];
    for (let x = 0; x < term.cols; x += 1) {
      line.getCell(x, cell);
      const internalCell = cell as unknown as CellInternals;
      const urlId = internalCell.hasExtendedAttrs() ? internalCell.extended.urlId : 0;
      const link = urlId ? links.getLinkData(urlId) : undefined;
      // An empty cell's foreground and flags are never visible: only its background counts.
      // Empty cells (also the right half of a wide character, whose left half is compared) show
      // only their background; a link on them cannot be clicked.
      // A wide character without its right half (in the last column, or its right half erased
      // on its own) is a state of xterm.js no output can reproduce — printed again it wraps, is
      // dropped, or the erase takes the whole character: not compared.
      const overhanging =
        cell.getWidth() === 2 && (x === term.cols - 1 || line.getCell(x + 1)?.getWidth() !== 0);
      const empty =
        cell.getChars() === '' ||
        overhanging ||
        (x === term.cols - 1 &&
          pending.has(y) &&
          cell.getChars() === ' ' &&
          attributes(cell) ===
            attributes(buffer.getNullCell()).replace(
              /^\[0,-1,0,-1/,
              `[0,-1,${cell.getBgColorMode()},${cell.getBgColor()}`,
            ));
      const style = empty
        ? JSON.stringify([cell.getBgColorMode(), cell.getBgColor()])
        : attributes(cell);
      const target = link && !empty ? `${link.id ?? ''}>${link.uri}` : '';
      row.push(`${empty ? '' : cell.getChars()}:${empty ? 1 : cell.getWidth()}:${style}:${target}`);
    }
    out.push(row);
  }
  // Rows only the old terminal had, below the last written one, are empty in both.
  const blank = (row: string[] | undefined): boolean =>
    row !== undefined && row[0] === 'starts' && row.slice(1).every((c) => c === ':1:[0,-1]:');
  while (blank(out[out.length - 1])) out.pop();
  return out;
}

function state(term: Terminal): unknown {
  const core = (term as unknown as Internals)._core._inputHandler;
  const { normal, alt } = core._bufferService.buffers;
  const active = term.buffer.active.type === 'alternate' ? alt : normal;
  const pendingLines = (buffer: InternalBuffer): Set<number> => {
    const lines = new Set<number>();
    if (buffer.x >= term.cols) lines.add(buffer.ybase + buffer.y);
    if (buffer.savedX >= term.cols)
      lines.add(buffer.ybase + Math.max(0, Math.min(term.rows - 1, buffer.savedY - buffer.ybase)));
    return lines;
  };
  const bufferState = (buffer: InternalBuffer) => ({
    // The true cursor: x === cols is a pending wrap (the next character goes to the next row).
    cursor: [buffer.x, buffer.y],
    region: [buffer.scrollTop, buffer.scrollBottom],
    saved: [
      buffer.savedX,
      Math.max(0, buffer.savedY - buffer.ybase),
      // DECSC keeps only the colours and flags (xterm.js copies fg/bg, not underline details).
      attributes(buffer.savedCurAttrData, true).replace(/,\d+,-?\d+\]$/, ']'),
      charsetName(buffer.savedCharset),
    ],
    tabs: Object.keys(buffer.tabs)
      .map(Number)
      .filter((col) => col < term.cols && buffer.tabs[col])
      .sort((a, b) => a - b),
  });
  return {
    type: term.buffer.active.type,
    modes: term.modes,
    hidden: core._coreService.isCursorHidden,
    cursorStyle: core._coreService.decPrivateModes.cursorStyle,
    cursorBlink: core._coreService.decPrivateModes.cursorBlink,
    mouse: [core._coreMouseService.activeProtocol, core._coreMouseService.activeEncoding],
    charsets: [0, 1, 2, 3].map((g) => charsetName(core._charsetService._charsets[g])),
    glevel: core._charsetService.glevel,
    attributes: attributes(core._curAttrData, true),
    // A hyperlink open at the cursor (the next characters belong to it).
    link: (() => {
      const data = core._curAttrData as CellInternals;
      const id = data.hasExtendedAttrs() ? data.extended.urlId : 0;
      const link = id ? core._oscLinkService.getLinkData(id) : undefined;
      return link ? `${link.id ?? ''}>${link.uri}` : null;
    })(),
    lnm: term.options.convertEol === true,
    title: core._windowTitle,
    titleStack: [...core._windowTitleStack],
    active: bufferState(active),
    // Under the alternate screen, the normal screen's cursor is its saved one (ESC [?1049h).
    normalSaved: term.buffer.active.type === 'alternate' ? bufferState(normal).saved : null,
    normalCells: cells(term, term.buffer.normal, pendingLines(normal)),
    altCells:
      term.buffer.active.type === 'alternate'
        ? cells(term, term.buffer.alternate, pendingLines(alt))
        : null,
  };
}

/** The first place two states differ (path and both values), for readable failures. */
function firstDifference(a: unknown, b: unknown, path = ''): string | null {
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const key of keys) {
      const found = firstDifference(
        (a as Record<string, unknown>)[key],
        (b as Record<string, unknown>)[key],
        `${path}.${key}`,
      );
      if (found !== null) return found;
    }
    return null;
  }
  return Object.is(a, b) ? null : `${path}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`;
}

async function snapshot(term: Terminal, scrollback?: number): Promise<string> {
  // sliceMs 0: yields after every group of rows, so resuming is exercised everywhere.
  const parts = await serializeIncrementally(term, {
    ...(scrollback === undefined ? {} : { scrollback }),
    sliceMs: 0,
    yieldNow: () => Promise.resolve(),
    checkAlive: () => undefined,
  });
  return parts.join('');
}

async function roundTrip(term: Terminal): Promise<{ before: unknown; after: unknown }> {
  const copy = terminal(term.cols, term.rows, 1000);
  await write(copy, await snapshot(term));
  return { before: state(term), after: state(copy) };
}

describe('snapshots reproduce the terminal', () => {
  for (let seed = 1; seed <= 200; seed += 1) {
    it(`random output, seed ${seed}`, async () => {
      const r = random(seed * 7919);
      const term = terminal(20 + int(r, 80), 5 + int(r, 25));
      await write(term, noise(seed, 30 + int(r, 300)));
      const { before, after } = await roundTrip(term);
      expect(firstDifference(after, before)).toBeNull();
    });
  }

  it('the cases the serialize addon gets wrong', async () => {
    const term = terminal(40, 12);
    // Scroll region and origin mode with the cursor inside it; hidden bar cursor; SGR mouse;
    // DEC graphics in G0; a saved cursor; a tab stop; curly red underline; a hyperlink.
    await write(
      term,
      'top\r\n\x1b[4:3m\x1b[58:2::255:0:0mcurly\x1b[59m\x1b[24m \x1b]8;;https://x.test\x1b\\link\x1b]8;;\x1b\\' +
        '\x1b[5;30H\x1b[1;31m\x1b7\x1b[0m\x1b[3;9r\x1b[?6h\x1b[2;4H\x1b[?25l\x1b[5 q' +
        '\x1b[?1002h\x1b[?1006h\x1b(0\x1b[3g\x1b[1;7H\x1bH\x1b[2;4H',
    );
    const { before, after } = await roundTrip(term);
    expect(after).toEqual(before);
    // The addon on its own loses them (the reason for this serialiser).
    const addon = new SerializeAddon();
    term.loadAddon(addon);
    const plain = terminal(40, 12);
    await write(plain, addon.serialize());
    expect(state(plain)).not.toEqual(before);
  });

  it('the alternate screen does not inherit the normal screen colours', async () => {
    const term = terminal(30, 8);
    await write(term, '\x1b[1;31mred bold\x1b[?1049h\x1b[0m\x1b[3;4Hplain in TUI\x1b[1;31m');
    const copy = terminal(30, 8);
    await write(copy, await snapshot(term));
    const cell = copy.buffer.alternate.getLine(2)?.getCell(3);
    expect(cell?.getChars()).toBe('p');
    expect(cell?.isBold()).toBe(0);
    expect(cell?.getFgColorMode()).toBe(0);
    expect(state(copy)).toEqual(state(term));
  });

  it('honours a scrollback limit', async () => {
    const term = terminal(50, 10, 5000);
    for (let i = 0; i < 300; i += 1) await write(term, `\x1b[3${i % 8}mline ${i}\x1b[0m\r\n`);
    const copy = terminal(50, 10, 5000);
    await write(copy, await snapshot(term, 20));
    expect(copy.buffer.normal.length).toBe(30);
    expect(copy.buffer.normal.getLine(0)?.translateToString(true)).toBe('line 271');
    expect(copy.buffer.normal.getLine(29)?.translateToString(true)).toBe('');
  });

  it('a 10 000-line truecolour buffer is serialised in slices that leave room for other work', async () => {
    const term = terminal(240, 50, 10_000);
    let line = '';
    for (let c = 0; c < 240; c += 1) line += `\x1b[38;2;${c};${(c * 7) % 256};99m#`;
    for (let i = 0; i < 10_000; i += 50) await write(term, `${line}\r\n`.repeat(50));
    const addon = new SerializeAddon();
    term.loadAddon(addon);
    const started = performance.now();
    addon.serialize();
    const blocking = performance.now() - started;
    const slices: number[] = [];
    let last = performance.now();
    const parts = await serializeIncrementally(term, {
      sliceMs: 4,
      yieldNow: () =>
        new Promise((resolve) => {
          slices.push(performance.now() - last);
          setImmediate(() => {
            last = performance.now();
            resolve();
          });
        }),
      checkAlive: () => undefined,
    });
    slices.push(performance.now() - last);
    const copy = terminal(240, 50, 10_000);
    await write(copy, parts.join(''));
    expect(copy.buffer.normal.length).toBe(term.buffer.normal.length);
    expect(copy.buffer.normal.getLine(1234)?.getCell(100)?.getFgColor()).toBe(
      term.buffer.normal.getLine(1234)?.getCell(100)?.getFgColor(),
    );
    slices.sort((a, b) => a - b);
    const p95 = slices[Math.floor(slices.length * 0.95)] ?? 0;
    console.log(
      `serialize 10k truecolour lines: addon blocks ${blocking.toFixed(0)} ms; ${slices.length} slices, p95 ${p95.toFixed(1)} ms, longest ${(slices[slices.length - 1] ?? 0).toFixed(1)} ms`,
    );
    // Relative to the addon on the same machine, and a percentile (a busy machine may preempt
    // any single slice). Unloaded: ~700 ms blocking vs slices of ~5 ms.
    expect(slices.length).toBeGreaterThan(20);
    expect(p95).toBeLessThan(blocking / 10);
    // Builds and serialises 10 000 wide lines twice: seconds, more on a busy machine.
  }, 30_000);

  it('stops when the session goes away', async () => {
    const term = terminal(40, 10, 5000);
    for (let i = 0; i < 500; i += 1) await write(term, `row ${i}\r\n`);
    await expect(
      serializeIncrementally(term, {
        sliceMs: 0,
        yieldNow: () => Promise.resolve(),
        checkAlive: () => {
          throw new Error('removed');
        },
      }),
    ).rejects.toThrow('removed');
  });
});
