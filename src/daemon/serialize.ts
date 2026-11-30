/**
 * Incremental terminal serialisation for attach and disk snapshots.
 *
 * `SerializeAddon.serialize()` walks the whole buffer in one synchronous call; with 10 000 lines
 * of truecolour output that takes hundreds of milliseconds, during which the daemon cannot echo
 * a keystroke for any session. This is a port of the addon's string serialiser (from
 * @xterm/addon-serialize 0.14.0, MIT licence, © 2019 The xterm.js authors) that does the same
 * work in time slices and yields to the event loop between them, returned as a list of parts so
 * that callers can stream it without building one huge string.
 *
 * It also carries the terminal state the addon loses, so that a client attaching inside nvim,
 * tmux or less sees exactly what the session has: underline styles and colours, hyperlinks
 * (OSC 8), the alternate screen without the normal screen's colours, scroll region, origin
 * mode, the cursor (absolute position, visibility, style), the saved cursor (DECSC), tab stops,
 * character sets and the mouse encoding. `tests/unit/daemon/serialize.test.ts` replays random
 * output and compares the two terminals cell by cell.
 *
 * The caller must keep the buffer unchanged until the returned promise settles (the session
 * holds back parser input meanwhile).
 */
import type { IBuffer, IBufferCell, Terminal } from '@xterm/headless';

/**
 * xterm.js internals the public API does not expose (the serialize addon reaches into
 * `_core._inputHandler` the same way). Isolated here; covered by the round-trip tests.
 */
interface ExtendedAttributes {
  readonly underlineStyle: number;
  /** -1: default; otherwise colour mode bits (0x3000000) and value. */
  readonly underlineColor: number;
  readonly urlId: number;
}
interface AttributeInternals {
  hasExtendedAttrs?(): number;
  getUnderlineStyle?(): number;
  readonly extended?: ExtendedAttributes;
}
interface InternalBuffer {
  readonly x: number;
  readonly y: number;
  readonly ybase: number;
  readonly scrollTop: number;
  readonly scrollBottom: number;
  readonly savedX: number;
  readonly savedY: number;
  readonly savedCurAttrData: Attributes;
  readonly savedCharset: Charset | undefined;
  readonly tabs: Readonly<Record<number, boolean | undefined>>;
}
type Charset = Readonly<Record<string, string | undefined>>;
interface InputHandlerInternals {
  readonly _curAttrData: Attributes;
  readonly _windowTitle: string;
  readonly _windowTitleStack: readonly string[];
  readonly _bufferService: { readonly buffers: { normal: InternalBuffer; alt: InternalBuffer } };
  readonly _coreService: {
    readonly isCursorHidden: boolean;
    readonly decPrivateModes: {
      cursorStyle?: 'block' | 'underline' | 'bar';
      cursorBlink?: boolean;
    };
  };
  readonly _coreMouseService: { readonly activeEncoding: string };
  readonly _charsetService: {
    readonly glevel: number;
    readonly _charsets: readonly (Charset | undefined)[];
  };
  readonly _oscLinkService: {
    getLinkData(id: number): { readonly uri: string; readonly id?: string } | undefined;
  };
}

function internals(terminal: Terminal): InputHandlerInternals {
  return (terminal as unknown as { _core: { _inputHandler: InputHandlerInternals } })._core
    ._inputHandler;
}

function extended(attributes: Attributes): ExtendedAttributes | null {
  const view = attributes as unknown as AttributeInternals;
  return view.hasExtendedAttrs?.() && view.extended ? view.extended : null;
}

function underlineStyle(attributes: Attributes): number {
  const view = attributes as unknown as AttributeInternals;
  return view.getUnderlineStyle?.() ?? (attributes.isUnderline() ? 1 : 0);
}

/**
 * -1 for the default: unset, or mode 0 ("the text colour", which xterm.js also uses). `pending`:
 * the parser's attributes keep a colour set without an underline for when one is switched on;
 * for cells only a colour in effect counts.
 */
function underlineColor(attributes: Attributes, pending = false): number {
  // On a cell, a colour without an underline is invisible.
  if (!pending && underlineStyle(attributes) === 0) return -1;
  const view = attributes as unknown as AttributeInternals;
  const colour =
    (pending ? view.extended?.underlineColor : extended(attributes)?.underlineColor) ?? -1;
  return colour === -1 || (colour & 0x3000000) === 0 ? -1 : colour;
}

const PALETTE_256 = 0x2000000;

/** Default attributes (what SGR 0 gives). */
const DEFAULT_ATTRIBUTES: Attributes = {
  getFgColorMode: () => 0,
  getFgColor: () => -1,
  getBgColorMode: () => 0,
  getBgColor: () => -1,
  isInverse: () => 0,
  isBold: () => 0,
  isUnderline: () => 0,
  isOverline: () => 0,
  isBlink: () => 0,
  isInvisible: () => 0,
  isItalic: () => 0,
  isDim: () => 0,
  isStrikethrough: () => 0,
  isAttributeDefault: () => true,
  isFgRGB: () => false,
  isFgPalette: () => false,
  isBgRGB: () => false,
  isBgPalette: () => false,
};
const linkOf = (attributes: Attributes): number => extended(attributes)?.urlId ?? 0;

const OSC8_CLOSE = '\u001b]8;;\u001b\\';

/** The attribute accessors cells and the parser's current attributes have in common. */
type Attributes = Pick<
  IBufferCell,
  | 'getFgColorMode'
  | 'getFgColor'
  | 'getBgColorMode'
  | 'getBgColor'
  | 'isInverse'
  | 'isBold'
  | 'isUnderline'
  | 'isOverline'
  | 'isBlink'
  | 'isInvisible'
  | 'isItalic'
  | 'isDim'
  | 'isStrikethrough'
  | 'isAttributeDefault'
  | 'isFgRGB'
  | 'isFgPalette'
  | 'isBgRGB'
  | 'isBgPalette'
>;

export interface IncrementalSerializeOptions {
  /** Rows of scrollback above the screen to include; everything when undefined. */
  readonly scrollback?: number;
  /** Longest stretch of work between two yields. */
  readonly sliceMs: number;
  /** Lets other work run; called between slices. */
  readonly yieldNow: () => Promise<void>;
  /** Checked after every yield; throwing aborts (e.g. the session was removed). */
  readonly checkAlive: () => void;
  /** State xterm.js keeps no record of (program-set colours), appended last. */
  readonly tail?: string;
}

/** Rows processed between two looks at the clock. */
const ROWS_PER_CHECK = 8;

function equalFg(a: Attributes, b: Attributes): boolean {
  return a.getFgColorMode() === b.getFgColorMode() && a.getFgColor() === b.getFgColor();
}

function equalBg(a: Attributes, b: Attributes): boolean {
  return a.getBgColorMode() === b.getBgColorMode() && a.getBgColor() === b.getBgColor();
}

function equalFlags(a: Attributes, b: Attributes, pending = false): boolean {
  return (
    a.isInverse() === b.isInverse() &&
    a.isBold() === b.isBold() &&
    a.isUnderline() === b.isUnderline() &&
    a.isOverline() === b.isOverline() &&
    a.isBlink() === b.isBlink() &&
    a.isInvisible() === b.isInvisible() &&
    a.isItalic() === b.isItalic() &&
    a.isDim() === b.isDim() &&
    a.isStrikethrough() === b.isStrikethrough() &&
    underlineStyle(a) === underlineStyle(b) &&
    underlineColor(a, pending) === underlineColor(b, pending)
  );
}

function diffStyle(cell: Attributes, oldCell: Attributes, pending = false): (number | string)[] {
  const sgr: (number | string)[] = [];
  const fgChanged = !equalFg(cell, oldCell);
  const bgChanged = !equalBg(cell, oldCell);
  const flagsChanged = !equalFlags(cell, oldCell, pending);
  if (!fgChanged && !bgChanged && !flagsChanged) return sgr;
  // Only SGR 0 gives the default underline colour back (SGR 59 stores "white" in xterm.js):
  // reset, then set what the cell has.
  if (underlineColor(cell, pending) === -1 && underlineColor(oldCell, pending) !== -1) {
    return [0, ...diffStyle(cell, DEFAULT_ATTRIBUTES, pending)];
  }
  if (cell.isAttributeDefault() && underlineColor(cell, pending) === -1) {
    if (!oldCell.isAttributeDefault() || underlineColor(oldCell, pending) !== -1) sgr.push(0);
    return sgr;
  }
  if (fgChanged) {
    const color = cell.getFgColor();
    if (cell.isFgRGB()) sgr.push(38, 2, (color >>> 16) & 0xff, (color >>> 8) & 0xff, color & 0xff);
    else if (cell.isFgPalette()) {
      // 38;5 also below 16: the mode is kept (the addon writes 3x/9x for those).
      if (color >= 16 || cell.getFgColorMode() === PALETTE_256) sgr.push(38, 5, color);
      else sgr.push(color & 8 ? 90 + (color & 7) : 30 + (color & 7));
    } else sgr.push(39);
  }
  if (bgChanged) {
    const color = cell.getBgColor();
    if (cell.isBgRGB()) sgr.push(48, 2, (color >>> 16) & 0xff, (color >>> 8) & 0xff, color & 0xff);
    else if (cell.isBgPalette()) {
      if (color >= 16 || cell.getBgColorMode() === PALETTE_256) sgr.push(48, 5, color);
      else sgr.push(color & 8 ? 100 + (color & 7) : 40 + (color & 7));
    } else sgr.push(49);
  }
  if (flagsChanged) {
    if (cell.isInverse() !== oldCell.isInverse()) sgr.push(cell.isInverse() ? 7 : 27);
    // SGR 22 ends bold and dim together (the addon lost the one that stayed on).
    const bold = cell.isBold() !== 0;
    const dim = cell.isDim() !== 0;
    if (bold !== (oldCell.isBold() !== 0) || dim !== (oldCell.isDim() !== 0)) {
      if ((!bold && oldCell.isBold()) || (!dim && oldCell.isDim())) sgr.push(22);
      if (bold && (!oldCell.isBold() || !dim)) sgr.push(1);
      if (dim && (!oldCell.isDim() || !bold)) sgr.push(2);
    }
    const style = underlineStyle(cell);
    if (style !== underlineStyle(oldCell))
      sgr.push(style === 0 ? 24 : style === 1 ? 4 : `4:${style}`);
    const colour = underlineColor(cell, pending);
    if (colour !== underlineColor(oldCell, pending)) {
      const mode = colour & 0x3000000;
      if (colour === -1) sgr.push(59);
      else if (mode === 0x3000000) {
        sgr.push(`58:2::${(colour >>> 16) & 0xff}:${(colour >>> 8) & 0xff}:${colour & 0xff}`);
      } else sgr.push(`58:5:${colour & 0xff}`);
    }
    if (cell.isOverline() !== oldCell.isOverline()) sgr.push(cell.isOverline() ? 53 : 55);
    if (cell.isBlink() !== oldCell.isBlink()) sgr.push(cell.isBlink() ? 5 : 25);
    if (cell.isInvisible() !== oldCell.isInvisible()) sgr.push(cell.isInvisible() ? 8 : 28);
    if (cell.isItalic() !== oldCell.isItalic()) sgr.push(cell.isItalic() ? 3 : 23);
    if (cell.isStrikethrough() !== oldCell.isStrikethrough()) {
      sgr.push(cell.isStrikethrough() ? 9 : 29);
    }
  }
  return sgr;
}

/** SGR from default attributes to `attributes` (empty when they are the default). */
function sgrFor(attributes: Attributes, defaults: Attributes): string {
  const sgr = diffStyle(attributes, defaults, true);
  return sgr.length > 0 ? `\u001b[${sgr.join(';')}m` : '';
}

/** Port of the addon's StringSerializeHandler, driven row by row. */
class BufferSerializer {
  private readonly rows: string[] = [];
  private readonly separators: string[] = [];
  private currentRow = '';
  private nullCellCount = 0;
  private readonly cursorStyle: IBufferCell;
  private cursorStyleRow = 0;
  private cursorStyleCol = 0;
  private readonly backgroundCell: IBufferCell;
  private lastContentCursorRow: number;
  private readonly cell1: IBufferCell;
  private readonly cell2: IBufferCell;
  private oldCell: IBufferCell;
  private readonly thisRowLastChar: IBufferCell;
  private readonly thisRowLastSecondChar: IBufferCell;
  private readonly nextRowFirstChar: IBufferCell;
  /** Hyperlink (OSC 8) the output currently has open; 0 for none. */
  private link = 0;

  constructor(
    private readonly buffer: IBuffer,
    private readonly terminal: Terminal,
    private readonly firstRow: number,
    private readonly lastRow: number,
  ) {
    this.cursorStyle = buffer.getNullCell();
    this.backgroundCell = buffer.getNullCell();
    this.cell1 = buffer.getNullCell();
    this.cell2 = buffer.getNullCell();
    this.oldCell = this.cell1;
    this.thisRowLastChar = buffer.getNullCell();
    this.thisRowLastSecondChar = buffer.getNullCell();
    this.nextRowFirstChar = buffer.getNullCell();
    this.lastContentCursorRow = firstRow;
  }

  serializeRow(row: number): void {
    const line = this.buffer.getLine(row);
    if (line) {
      const endColumn = row === this.lastRow ? this.terminal.cols : line.length;
      for (let col = 0; col < endColumn; col += 1) {
        const cell = line.getCell(col, this.oldCell === this.cell1 ? this.cell2 : this.cell1);
        if (!cell) continue;
        this.nextCell(cell, row, col);
        this.oldCell = cell;
      }
    }
    this.rowEnd(row, row === this.lastRow);
  }

  private rowEnd(row: number, isLastRow: boolean): void {
    // A coloured empty cell at the end of the line must be padded back, or its colour is lost.
    if (this.nullCellCount > 0 && !equalBg(this.cursorStyle, this.backgroundCell)) {
      this.currentRow += `\u001b[${this.nullCellCount}X`;
    }
    let separator = '';
    if (!isLastRow) {
      // Enable BCE: from here on the separator scrolls, and the new row gets the current
      // background (the addon was one row late and left such rows coloured).
      if (row - this.firstRow >= this.terminal.rows - 1) {
        this.buffer.getLine(this.cursorStyleRow)?.getCell(this.cursorStyleCol, this.backgroundCell);
      }
      const currentLine = this.buffer.getLine(row);
      const nextLine = this.buffer.getLine(row + 1);
      if (!currentLine || !nextLine) throw new Error(`row ${row} vanished while serialising`);
      if (!nextLine.isWrapped) {
        separator = '\r\n';
      } else {
        const thisRowLastChar = currentLine.getCell(currentLine.length - 1, this.thisRowLastChar);
        const thisRowLastSecondChar = currentLine.getCell(
          currentLine.length - 2,
          this.thisRowLastSecondChar,
        );
        const nextRowFirstChar = nextLine.getCell(0, this.nextRowFirstChar);
        if (!thisRowLastChar || !thisRowLastSecondChar || !nextRowFirstChar) {
          throw new Error(`cells of row ${row} vanished while serialising`);
        }
        const isNextRowFirstCharDoubleWidth = nextRowFirstChar.getWidth() > 1;
        // Whether this wrap can come about naturally (the cursor at the overflow position).
        let isValid = false;
        // The addon's operator precedence, kept: (chars && double) ? count <= 1 : count <= 0.
        const canOverflow =
          nextRowFirstChar.getChars() && isNextRowFirstCharDoubleWidth
            ? this.nullCellCount <= 1
            : this.nullCellCount <= 0;
        if (canOverflow) {
          if (
            (thisRowLastChar.getChars() || thisRowLastChar.getWidth() === 0) &&
            equalBg(thisRowLastChar, nextRowFirstChar)
          ) {
            isValid = true;
          }
          if (
            isNextRowFirstCharDoubleWidth &&
            (thisRowLastSecondChar.getChars() || thisRowLastSecondChar.getWidth() === 0) &&
            equalBg(thisRowLastChar, nextRowFirstChar) &&
            equalBg(thisRowLastSecondChar, nextRowFirstChar)
          ) {
            isValid = true;
          }
        }
        if (!isValid) {
          // Force the wrap: print enough characters, then move back and erase the next line's head.
          separator = '-'.repeat(this.nullCellCount + 1);
          // The dash that wrapped is erased in the next row's colours, not this row's.
          separator += equalBg(this.cursorStyle, nextRowFirstChar)
            ? '\u001b[1D\u001b[1X'
            : `\u001b[1D${backgroundSgr(nextRowFirstChar) || '\u001b[49m'}\u001b[1X` +
              (backgroundSgr(this.cursorStyle) || '\u001b[49m');
          if (this.nullCellCount > 0) {
            // Back to the dashes and erase them. CSI 0 C/D moves by one, so 0 is left out.
            const content = currentLine.length - this.nullCellCount;
            separator += '\u001b[A';
            if (content > 0) separator += `\u001b[${content}C`;
            separator += `\u001b[${this.nullCellCount}X`;
            if (content > 0) separator += `\u001b[${content}D`;
            separator += '\u001b[B';
          }
          this.lastContentCursorRow = row + 1;
        }
      }
    }
    this.rows.push(this.currentRow);
    this.separators.push(separator);
    this.currentRow = '';
    this.nullCellCount = 0;
  }

  private nextCell(cell: IBufferCell, row: number, col: number): void {
    // A width-0 cell is the placeholder after a wide character.
    if (cell.getWidth() === 0) return;
    const isEmptyCell = cell.getChars() === '';
    const sgr = diffStyle(cell, this.cursorStyle);
    // An empty cell's style only counts as changed with its background (its foreground is unused).
    const styleChanged = isEmptyCell ? !equalBg(this.cursorStyle, cell) : sgr.length > 0;
    if (styleChanged) {
      if (this.nullCellCount > 0) {
        if (!equalBg(this.cursorStyle, this.backgroundCell)) {
          this.currentRow += `\u001b[${this.nullCellCount}X`;
        }
        this.currentRow += `\u001b[${this.nullCellCount}C`;
        this.nullCellCount = 0;
      }
      this.lastContentCursorRow = row;
      this.currentRow += `\u001b[${sgr.join(';')}m`;
      const line = this.buffer.getLine(row);
      if (line !== undefined) {
        line.getCell(col, this.cursorStyle);
        this.cursorStyleRow = row;
        this.cursorStyleCol = col;
      }
    }
    if (isEmptyCell) {
      // A coloured empty cell is visible: its row must not be trimmed away at the end.
      if (cell.getBgColorMode() !== 0 || cell.isInverse()) this.lastContentCursorRow = row;
      this.nullCellCount += cell.getWidth();
      return;
    }
    if (this.nullCellCount > 0) {
      if (equalBg(this.cursorStyle, this.backgroundCell)) {
        this.currentRow += `\u001b[${this.nullCellCount}C`;
      } else {
        this.currentRow += `\u001b[${this.nullCellCount}X`;
        this.currentRow += `\u001b[${this.nullCellCount}C`;
      }
      this.nullCellCount = 0;
    }
    const link = linkOf(cell);
    if (link !== this.link) {
      this.currentRow += link === 0 ? OSC8_CLOSE : this.openLink(link);
      this.link = link;
    }
    this.currentRow += cell.getChars();
    this.lastContentCursorRow = row;
  }

  private openLink(id: number): string {
    const data = internals(this.terminal)._oscLinkService.getLinkData(id);
    if (!data) return OSC8_CLOSE;
    return `\u001b]8;${data.id === undefined ? '' : `id=${data.id}`};${data.uri}\u001b\\`;
  }

  /**
   * The rows (the addon's _serializeString without its cursor fix-up: the caller positions the
   * cursor absolutely). Ends with SGR and any hyperlink reset.
   */
  finish(): string[] {
    let rowEnd = this.rows.length;
    // Without scrollback the output stops after the last row with content.
    if (this.buffer.length - this.firstRow <= this.terminal.rows) {
      rowEnd = this.lastContentCursorRow + 1 - this.firstRow;
    }
    const parts: string[] = [];
    for (let i = 0; i < rowEnd; i += 1) {
      parts.push(this.rows[i] ?? '');
      if (i + 1 < rowEnd) parts.push(this.separators[i] ?? '');
    }
    parts.push(`${this.link === 0 ? '' : OSC8_CLOSE}\u001b[0m`);
    return parts;
  }
}

const cup = (row: number, col: number): string => `\u001b[${row + 1};${col + 1}H`;

/** Designation sequence (ESC ( etc.) of a character set: DEC graphics, UK, else US ASCII. */
function designator(charset: Charset | undefined): string {
  if (charset === undefined) return 'B';
  if (charset.q === '\u2500') return '0';
  if (charset['#'] === '£') return 'A';
  return 'B';
}

/** Tab stops when they differ from the default (every 8 columns). */
function tabStops(buffer: InternalBuffer, cols: number): string {
  const stops: number[] = [];
  let standard = true;
  for (let col = 0; col < cols; col += 1) {
    const stop = buffer.tabs[col] === true;
    if (stop) stops.push(col);
    if (stop !== (col % 8 === 0)) standard = false;
  }
  if (standard) return '';
  return `\u001b[3g${stops.map((col) => `\u001b[${col + 1}G\u001bH`).join('')}`;
}

/**
 * After a buffer's rows: tab stops, the saved cursor (DECSC with its attributes and character
 * set), scroll region and origin mode, then the cursor, absolutely. `restore` is false for the
 * normal screen under an alternate one: its cursor is then left at the saved position, which
 * the ESC [?1049h that follows saves again.
 */
function bufferTail(
  terminal: Terminal,
  buffer: InternalBuffer,
  defaults: Attributes,
  restore: boolean,
): string {
  const { rows, cols } = terminal;
  let out = tabStops(buffer, cols);
  const savedRow = Math.max(0, Math.min(rows - 1, buffer.savedY - buffer.ybase));
  // DECSC saves the character set in use: G0, selected (SI). Nothing for what a fresh terminal
  // has (charsetsAndAttributes designates G0 again afterwards).
  const savedSet = designator(buffer.savedCharset);
  const savedCharset = savedSet === 'B' ? '' : `\u000f\u001b(${savedSet}`;
  const savedSgr = sgrFor(buffer.savedCurAttrData, defaults);
  const savedCursor = (): string =>
    cursorAt(terminal, buffer, savedRow, buffer.savedX, buffer.ybase + savedRow, defaults) +
    savedCharset +
    savedSgr;
  if (!restore) return out + savedCursor();
  if (savedCharset !== '' || savedSgr !== '' || savedRow !== 0 || buffer.savedX !== 0) {
    out += `${savedCursor()}\u001b7${savedSgr === '' ? '' : '\u001b[0m'}`;
  }
  if (buffer.scrollTop !== 0 || buffer.scrollBottom !== rows - 1) {
    out += `\u001b[${buffer.scrollTop + 1};${buffer.scrollBottom + 1}r`;
  }
  const origin = terminal.modes.originMode;
  if (origin) out += '\u001b[?6h';
  return (
    out +
    cursorAt(
      terminal,
      buffer,
      buffer.y - (origin ? buffer.scrollTop : 0),
      buffer.x,
      buffer.ybase + buffer.y,
      defaults,
    )
  );
}

/**
 * The cursor to `row`/`x` (as CUP counts rows: origin mode is the caller's business). x === cols
 * is a pending wrap — the cursor sits past the last column until the next character, which goes
 * to the next row. It is reached the way programs reach it: the row's last character is printed
 * again (its own attributes and link, in US ASCII; the caller sets attributes and character sets
 * afterwards). When that cell is empty, a space is printed there (see below). The default SGR
 * is left in place.
 */
function cursorAt(
  terminal: Terminal,
  buffer: InternalBuffer,
  row: number,
  x: number,
  line: number,
  defaults: Attributes,
): string {
  const { cols } = terminal;
  if (x < cols) return cup(row, x);
  const alternate = buffer === internals(terminal)._bufferService.buffers.alt;
  const lines = alternate ? terminal.buffer.alternate : terminal.buffer.normal;
  /** Prints the last character of buffer line `index` again, at CUP row `cupRow`. */
  const reprint = (index: number, cupRow: number): string | null => {
    const source = lines.getLine(index);
    const cell = source?.getCell(cols - 1);
    const wideStart = cell && cell.getWidth() === 0 ? source?.getCell(cols - 2) : undefined;
    const printed = wideStart ?? cell;
    if (!printed || printed.getChars() === '') return null;
    const sgr = sgrFor(printed, defaults);
    const urlId = extended(printed)?.urlId ?? 0;
    const data = urlId ? internals(terminal)._oscLinkService.getLinkData(urlId) : undefined;
    const open = data
      ? `\u001b]8;${data.id === undefined ? '' : `id=${data.id}`};${data.uri}\u001b\\`
      : '';
    const close = data ? OSC8_CLOSE : '';
    const column = wideStart ? cols - 2 : cols - 1;
    return `${cup(cupRow, column)}\u000f\u001b(B${sgr}${open}${printed.getChars()}${close}\u001b[0m`;
  };
  const here = reprint(line, row);
  if (here !== null) return here;
  // An empty last cell (the row scrolled under a pending cursor, CSI S/T — the only moves that
  // keep it): a space there (it looks the same, in the cell's colours) gets the cursor there.
  const blank = lines.getLine(line)?.getCell(cols - 1);
  return `${cup(row, cols - 1)}\u000f\u001b(B${blank ? backgroundSgr(blank) : ''} \u001b[0m`;
}

/** SGR for a cell's background only (an empty cell shows nothing else). */
function backgroundSgr(cell: IBufferCell): string {
  const colour = cell.getBgColor();
  if (cell.isBgRGB()) {
    return `\u001b[48;2;${(colour >>> 16) & 255};${(colour >>> 8) & 255};${colour & 255}m`;
  }
  if (cell.isBgPalette()) {
    // 16-colour codes and the 256-colour form are different colour modes to xterm.js.
    if (cell.getBgColorMode() === 0x1000000) {
      return `\u001b[${colour < 8 ? 40 + colour : 92 + colour}m`;
    }
    return `\u001b[48;5;${colour}m`;
  }
  return '';
}

/**
 * Character sets G0–G3 (where not US ASCII; G0 always when a saved cursor designated one), the
 * one in use, and the current attributes (last: they stay).
 */
function charsetsAndAttributes(
  terminal: Terminal,
  defaults: Attributes,
  g0Changed: boolean,
): string {
  const state = internals(terminal);
  const { _charsets: sets, glevel } = state._charsetService;
  let out = ['(', ')', '*', '+']
    .map((g, i) => {
      const set = designator(sets[i]);
      return set !== 'B' || (i === 0 && g0Changed) ? `\u001b${g}${set}` : '';
    })
    .join('');
  out += ['', '\u000e', '\u001bn', '\u001bo'][glevel] ?? '';
  out += sgrFor(state._curAttrData, defaults);
  // A hyperlink open at the cursor: what is printed next belongs to it.
  const urlId = extended(state._curAttrData)?.urlId ?? 0;
  const link = urlId ? state._oscLinkService.getLinkData(urlId) : undefined;
  if (link) out += `\u001b]8;${link.id === undefined ? '' : `id=${link.id}`};${link.uri}\u001b\\`;
  return out;
}

/** The window title and the titles pushed before it (CSI 22 t), oldest first. */
function titles(terminal: Terminal): string {
  const state = internals(terminal);
  let out = '';
  for (const title of state._windowTitleStack) out += `\u001b]2;${title}\u0007\u001b[22;2t`;
  if (out !== '' || state._windowTitle !== '') out += `\u001b]2;${state._windowTitle}\u0007`;
  return out;
}

/** Cursor visibility and style, mouse encoding: what the addon's modes leave out. */
function extraModes(terminal: Terminal): string {
  const state = internals(terminal);
  let out = state._coreService.isCursorHidden ? '\u001b[?25l' : '';
  const { cursorStyle, cursorBlink } = state._coreService.decPrivateModes;
  if (cursorStyle !== undefined) {
    const base = cursorStyle === 'block' ? 1 : cursorStyle === 'underline' ? 3 : 5;
    out += `\u001b[${base + (cursorBlink === false ? 1 : 0)} q`;
  }
  const encoding = state._coreMouseService.activeEncoding;
  if (encoding === 'SGR') out += '\u001b[?1006h';
  if (encoding === 'SGR_PIXELS') out += '\u001b[?1016h';
  return out;
}

function serializeModes(terminal: Terminal): string {
  let content = '';
  const modes = terminal.modes;
  if (modes.applicationCursorKeysMode) content += '\x1b[?1h';
  if (modes.applicationKeypadMode) content += '\x1b[?66h';
  if (modes.bracketedPasteMode) content += '\x1b[?2004h';
  if (modes.insertMode) content += '\x1b[4h';
  // LNM: a line feed also returns to the first column (xterm.js keeps it as convertEol).
  if (terminal.options.convertEol) content += '\x1b[20h';
  // Origin mode is set with the cursor (bufferTail): setting it homes the cursor.
  if (modes.reverseWraparoundMode) content += '\x1b[?45h';
  if (modes.sendFocusMode) content += '\x1b[?1004h';
  if (!modes.wraparoundMode) content += '\x1b[?7l';
  switch (modes.mouseTrackingMode) {
    case 'x10':
      content += '\x1b[?9h';
      break;
    case 'vt200':
      content += '\x1b[?1000h';
      break;
    case 'drag':
      content += '\x1b[?1002h';
      break;
    case 'any':
      content += '\x1b[?1003h';
      break;
    case 'none':
      break;
  }
  return content;
}

/** Rows [first, last] of a buffer, as the addon's "serialize by scrollback" selects them. */
function rowRange(terminal: Terminal, buffer: IBuffer, scrollback?: number): [number, number] {
  const maxRows = buffer.length;
  const rows =
    scrollback === undefined ? maxRows : Math.max(0, Math.min(scrollback + terminal.rows, maxRows));
  return [maxRows - rows, maxRows - 1];
}

/**
 * Serialises the terminal (at most `scrollback` rows above the screen), yielding between time
 * slices. Written into a fresh terminal of the same size, the joined parts reproduce it.
 */
export async function serializeIncrementally(
  terminal: Terminal,
  options: IncrementalSerializeOptions,
): Promise<string[]> {
  const normal = terminal.buffer.normal;
  const [first, last] = rowRange(terminal, normal, options.scrollback);
  const serializer = new BufferSerializer(normal, terminal, first, last);
  let sliceStart = performance.now();
  for (let row = first; row <= last; row += 1) {
    serializer.serializeRow(row);
    if ((row - first) % ROWS_PER_CHECK === ROWS_PER_CHECK - 1) {
      if (performance.now() - sliceStart >= options.sliceMs) {
        await options.yieldNow();
        options.checkAlive();
        sliceStart = performance.now();
      }
    }
  }
  const parts = serializer.finish();
  const defaults = normal.getNullCell();
  const { buffers } = internals(terminal)._bufferService;
  const inAlternate = terminal.buffer.active.type === 'alternate';
  parts.push(bufferTail(terminal, buffers.normal, defaults, !inAlternate));
  if (inAlternate) {
    // The alternate screen has no scrollback: a screenful, done in one go. It starts from
    // default attributes, not with the normal screen's colours.
    const alternate = terminal.buffer.alternate;
    const [altFirst, altLast] = rowRange(terminal, alternate);
    const alt = new BufferSerializer(alternate, terminal, altFirst, altLast);
    for (let row = altFirst; row <= altLast; row += 1) alt.serializeRow(row);
    // ?1049h clears with the attributes it saved; ASCII and default colours for the content.
    parts.push('\u001b[?1049h\u001b(B\u000f\u001b[0m\u001b[2J\u001b[H', ...alt.finish());
    parts.push(bufferTail(terminal, buffers.alt, defaults, true));
  }
  const g0Changed = [buffers.normal, buffers.alt].some(
    (buffer) => designator(buffer.savedCharset) !== 'B',
  );
  parts.push(
    charsetsAndAttributes(terminal, defaults, g0Changed),
    serializeModes(terminal),
    extraModes(terminal),
    titles(terminal),
    options.tail ?? '',
  );
  return parts;
}
