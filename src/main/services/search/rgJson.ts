/**
 * Incremental parser for `rg --json` output, built so that one pathological file (a 2 MB
 * minified line matching "a" 300 000 times) can never stall the main process:
 *
 * - Output is split into records by scanning only each new chunk for "\n" (JSON strings escape
 *   line breaks, so a raw "\n" only ever ends a record).
 * - ripgrep reports UTF-8 byte offsets; they become UTF-16 offsets (what the renderer slices
 *   with) in one forward pass over the line per record, not one decode per submatch.
 * - Matches are counted as they are parsed: at `maxMatches` the parser reports the file so far,
 *   calls `onLimit` (the caller stops ripgrep) and ignores the rest.
 * - A single line keeps at most {@link MAX_LINE_RANGES} ranges, and a record longer than
 *   {@link MAX_RECORD_CHARS} is never buffered or `JSON.parse`d: its beginning (path and the
 *   start of the line) is kept, the rest is only scanned for `line_number` and submatch offsets
 *   (`,"start":` cannot occur inside a JSON string: quotes there are escaped).
 * - Long lines are shortened to a window around the matches for the renderer.
 */
import type { SearchFileResult, SearchLine } from '@shared/ipc/services/search';

/** Longest line preview sent to the renderer (UTF-16 units). */
export const MAX_PREVIEW = 400;
/** Context kept before the first match when a line is shortened. */
const LEAD = 60;
/** Ranges kept per line (all matches still count towards the total). */
export const MAX_LINE_RANGES = 200;
/** Records longer than this are scanned, never parsed as a whole. */
export const MAX_RECORD_CHARS = 1024 * 1024;
/** Beginning of an oversized record that is kept (path, first part of the line). */
const HEAD_CHARS = 64 * 1024;

interface RgText {
  readonly text?: string;
  readonly bytes?: string;
}

interface RgSubmatch {
  readonly start: number;
  readonly end: number;
}

type RgMessage =
  | { readonly type: 'begin'; readonly data: { readonly path: RgText } }
  | {
      readonly type: 'match';
      readonly data: {
        readonly path: RgText;
        readonly lines: RgText;
        readonly line_number: number | null;
        readonly submatches: readonly RgSubmatch[];
      };
    }
  | { readonly type: 'end'; readonly data: { readonly path: RgText } }
  | { readonly type: 'summary' | 'context'; readonly data: unknown };

function decodeRgText(value: RgText): { text: string; bytes: Uint8Array } {
  if (value.text !== undefined) {
    return { text: value.text, bytes: new TextEncoder().encode(value.text) };
  }
  const bytes = Uint8Array.from(atob(value.bytes ?? ''), (c) => c.charCodeAt(0));
  return { text: new TextDecoder().decode(bytes), bytes };
}

/** UTF-16 offset of a UTF-8 byte offset (invalid sequences count as one replacement char). */
export function utf16Offset(bytes: Uint8Array, byteOffset: number): number {
  return utf16Offsets(bytes, [byteOffset])[0] ?? 0;
}

/**
 * Length in UTF-8 bytes of the well-formed sequence starting at `index`, or — when it is not
 * well-formed — of its maximal subpart (at least 1), as the WHATWG decoder sees it: each maximal
 * subpart of an ill-formed sequence becomes exactly one U+FFFD.
 */
function sequenceAt(bytes: Uint8Array, index: number): { length: number; valid: boolean } {
  const lead = bytes[index] ?? 0;
  if (lead < 0x80) return { length: 1, valid: true };
  let needed: number;
  let lower = 0x80;
  let upper = 0xbf;
  if (lead >= 0xc2 && lead <= 0xdf) needed = 1;
  else if (lead >= 0xe0 && lead <= 0xef) {
    needed = 2;
    if (lead === 0xe0) lower = 0xa0;
    if (lead === 0xed) upper = 0x9f;
  } else if (lead >= 0xf0 && lead <= 0xf4) {
    needed = 3;
    if (lead === 0xf0) lower = 0x90;
    if (lead === 0xf4) upper = 0x8f;
  } else return { length: 1, valid: false };
  for (let seen = 1; seen <= needed; seen += 1) {
    const byte = bytes[index + seen];
    if (byte === undefined || byte < lower || byte > upper) return { length: seen, valid: false };
    lower = 0x80;
    upper = 0xbf;
  }
  return { length: needed + 1, valid: true };
}

/**
 * UTF-16 offsets of ascending UTF-8 byte offsets, in one pass, counted exactly like
 * `TextDecoder` decodes (so highlights line up in files that are not valid UTF-8, e.g. CP1250):
 * a 4-byte character is a surrogate pair (2 units), every other character 1, and each maximal
 * subpart of an ill-formed sequence one replacement character.
 */
export function utf16Offsets(bytes: Uint8Array, byteOffsets: readonly number[]): number[] {
  const result: number[] = [];
  let units = 0;
  let index = 0;
  for (const target of byteOffsets) {
    const end = Math.min(target, bytes.length);
    while (index < end) {
      const { length, valid } = sequenceAt(bytes, index);
      units += valid && length === 4 ? 2 : 1;
      index += length;
    }
    result.push(units);
  }
  return result;
}

function stripLineBreak(text: string): string {
  return text.replace(/\r?\n$/, '');
}

/** Shortens a long line to a window around its matches, shifting the ranges accordingly. */
export function previewLine(
  text: string,
  ranges: readonly (readonly [number, number])[],
): { text: string; ranges: [number, number][] } {
  const all = ranges.map(([s, e]) => [s, e] as [number, number]);
  if (text.length <= MAX_PREVIEW) return { text, ranges: all };
  const first = all[0]?.[0] ?? 0;
  const start = Math.max(0, first - LEAD);
  const end = Math.min(text.length, start + MAX_PREVIEW);
  const prefix = start > 0 ? '…' : '';
  const suffix = end < text.length ? '…' : '';
  const shift = prefix.length - start;
  return {
    text: `${prefix}${text.slice(start, end)}${suffix}`,
    ranges: all
      .filter(([s]) => s < end)
      .map(([s, e]) => [s + shift, Math.min(e, end) + shift] as [number, number]),
  };
}

/**
 * The longest complete prefix of the JSON string body starting at `start` (just after the
 * opening quote), decoded. Stops at the closing quote or at the end of `json`, never splitting
 * an escape sequence.
 */
function jsonStringPrefix(json: string, start: number): string {
  let index = start;
  let safe = start;
  while (index < json.length) {
    const char = json[index];
    if (char === '"') {
      safe = index;
      break;
    }
    if (char === '\\') {
      const width = json[index + 1] === 'u' ? 6 : 2;
      if (index + width > json.length) break;
      index += width;
    } else {
      index += 1;
    }
    safe = index;
  }
  try {
    return JSON.parse(`"${json.slice(start, safe)}"`) as string;
  } catch {
    return '';
  }
}

/** Text of the line from the kept beginning of an oversized match record. */
function lineFromHead(head: string): { text: string; bytes: Uint8Array } {
  const textKey = head.indexOf('"lines":{"text":"');
  if (textKey >= 0) {
    const text = jsonStringPrefix(head, textKey + '"lines":{"text":"'.length);
    return { text, bytes: new TextEncoder().encode(text) };
  }
  const bytesKey = head.indexOf('"lines":{"bytes":"');
  if (bytesKey >= 0) {
    const from = bytesKey + '"lines":{"bytes":"'.length;
    const quote = head.indexOf('"', from);
    const encoded = head.slice(from, quote < 0 ? head.length : quote);
    return decodeRgText({ bytes: encoded.slice(0, encoded.length - (encoded.length % 4)) });
  }
  return { text: '', bytes: new Uint8Array() };
}

const LINE_NUMBER = /,"line_number":(\d+)/;
const SUBMATCH = /,"start":(\d+),"end":(\d+)/g;
/** Long enough to hold any pattern above that straddles two chunks. */
const CARRY = 64;

export interface RgParserOptions {
  /** Turns ripgrep's path (relative to its cwd) into the absolute path to report. */
  readonly resolvePath: (path: string) => string;
  /** Called for every completed file (and for the partial file when the limit is reached). */
  readonly onFile: (file: SearchFileResult, matchCount: number) => void;
  /** Total matches after which parsing stops (default: no limit). */
  readonly maxMatches?: number;
  /** Called once when `maxMatches` is reached; the caller should stop ripgrep. */
  readonly onLimit?: () => void;
}

interface OversizedRecord {
  head: string;
  /** Unscanned tail of the previous chunk (patterns may straddle chunks). */
  carry: string;
  line: number | null;
  offsets: [number, number][];
  matches: number;
  /** The match limit is reached inside this record: nothing after it counts. */
  full: boolean;
}

export class RgJsonParser {
  /** Pieces of the record being received (joined only when it is complete). */
  private pieces: string[] = [];
  private pendingLength = 0;
  private oversized: OversizedRecord | null = null;
  private current: { path: string; lines: SearchLine[]; matches: number } | null = null;
  private total = 0;
  private stopped = false;

  constructor(private readonly options: RgParserOptions) {}

  /** True once the match limit was reached (everything after is ignored). */
  get limited(): boolean {
    return this.stopped;
  }

  /** Feeds a chunk of stdout (any split). */
  push(chunk: string): void {
    let from = 0;
    while (!this.stopped && from < chunk.length) {
      const newline = chunk.indexOf('\n', from);
      const piece = chunk.slice(from, newline < 0 ? chunk.length : newline);
      this.append(piece);
      if (newline < 0) return;
      this.completeRecord();
      from = newline + 1;
    }
  }

  /** Flushes a final unterminated line. */
  end(): void {
    if (!this.stopped) this.completeRecord();
    this.finishFile();
  }

  private append(piece: string): void {
    if (piece === '') return;
    if (this.oversized) {
      this.scan(this.oversized, piece);
    } else {
      this.pieces.push(piece);
      this.pendingLength += piece.length;
    }
    if (!this.oversized && this.pendingLength > MAX_RECORD_CHARS) {
      const record = this.pieces.join('');
      this.pieces = [];
      this.pendingLength = 0;
      this.oversized = {
        head: record.slice(0, HEAD_CHARS),
        carry: '',
        line: null,
        offsets: [],
        matches: 0,
        full: false,
      };
      this.scan(this.oversized, record);
    }
    // At the limit there is no need to read the rest of the line.
    if (this.oversized?.full) {
      const full = this.oversized;
      this.oversized = null;
      this.addOversized(full);
    }
  }

  /**
   * Looks for `line_number` and submatch offsets in the next part of an oversized record. A
   * pattern is taken only when a character follows it (its digits might continue in the next
   * chunk); the last {@link CARRY} characters are scanned again with the next chunk, where
   * anything ending before them was already taken.
   */
  private scan(record: OversizedRecord, piece: string): void {
    const text = record.carry + piece;
    const seen = record.carry.length;
    if (record.line === null) {
      const found = LINE_NUMBER.exec(text);
      if (found && found.index + found[0].length < text.length) record.line = Number(found[1]);
    }
    SUBMATCH.lastIndex = 0;
    for (let found = SUBMATCH.exec(text); found; found = SUBMATCH.exec(text)) {
      const end = found.index + found[0].length;
      if (end < seen) continue;
      if (end >= text.length) break;
      record.matches += 1;
      if (record.offsets.length < MAX_LINE_RANGES)
        record.offsets.push([Number(found[1]), Number(found[2])]);
      if (record.matches >= this.budgetLeft()) {
        record.full = true;
        break;
      }
    }
    record.carry = text.slice(-CARRY);
  }

  private budgetLeft(): number {
    return (this.options.maxMatches ?? Number.POSITIVE_INFINITY) - this.total;
  }

  private completeRecord(): void {
    const record = this.oversized;
    if (record) {
      this.oversized = null;
      // The last submatch may have ended exactly at the chunk end above.
      this.scan(record, '\n');
      this.addOversized(record);
      return;
    }
    if (this.pendingLength === 0) return;
    const line = this.pieces.join('');
    this.pieces = [];
    this.pendingLength = 0;
    if (line.trim() !== '') this.handle(line);
  }

  private handle(line: string): void {
    let message: RgMessage;
    try {
      message = JSON.parse(line) as RgMessage;
    } catch {
      return; // Not JSON (cannot happen with --json); ignore rather than abort the search.
    }
    switch (message.type) {
      case 'begin':
        this.finishFile();
        this.current = {
          path: this.options.resolvePath(decodeRgText(message.data.path).text),
          lines: [],
          matches: 0,
        };
        break;
      case 'match': {
        const { text, bytes } = decodeRgText(message.data.lines);
        const offsets = message.data.submatches.map(
          ({ start, end }) => [start, end] as [number, number],
        );
        this.addMatch(message.data.line_number ?? 0, text, bytes, offsets, offsets.length);
        break;
      }
      case 'end':
        this.finishFile();
        break;
      case 'summary':
      case 'context':
        break;
    }
  }

  private addOversized(record: OversizedRecord): void {
    // Only match records grow this large; anything else is dropped.
    if (!record.head.startsWith('{"type":"match"')) return;
    const { text, bytes } = lineFromHead(record.head);
    // Offsets beyond the kept beginning cannot be shown (the preview is a window anyway).
    const shown = record.offsets.filter(([, end]) => end <= bytes.length);
    this.addMatch(record.line ?? 0, text, bytes, shown, record.matches);
  }

  /** `count`: submatches of the line (may exceed the ranges kept). */
  private addMatch(
    lineNumber: number,
    text: string,
    bytes: Uint8Array,
    byteRanges: readonly (readonly [number, number])[],
    count: number,
  ): void {
    const current = this.current;
    if (!current) return;
    const budget = this.budgetLeft();
    const counted = Math.min(Math.max(1, count), budget);
    const kept = byteRanges.slice(0, Math.min(MAX_LINE_RANGES, counted));
    const flat = kept.flatMap(([start, end]) => [start, end]);
    // ripgrep reports submatches in order; sort anyway so one pass suffices.
    const order = flat.map((_, i) => i).sort((a, b) => (flat[a] ?? 0) - (flat[b] ?? 0));
    const sorted = utf16Offsets(
      bytes,
      order.map((i) => flat[i] ?? 0),
    );
    const units: number[] = [];
    order.forEach((original, position) => {
      units[original] = sorted[position] ?? 0;
    });
    const ranges = kept.map((_, i) => [units[2 * i] ?? 0, units[2 * i + 1] ?? 0] as const);
    const preview = previewLine(stripLineBreak(text), ranges);
    current.lines.push({
      line: lineNumber,
      column: (ranges[0]?.[0] ?? 0) + 1,
      text: preview.text,
      ranges: preview.ranges,
    });
    current.matches += counted;
    this.total += counted;
    if (this.budgetLeft() <= 0) {
      this.stopped = true;
      this.pieces = [];
      this.pendingLength = 0;
      this.oversized = null;
      this.finishFile();
      this.options.onLimit?.();
    }
  }

  private finishFile(): void {
    const current = this.current;
    this.current = null;
    if (current && current.lines.length > 0)
      this.options.onFile({ path: current.path, lines: current.lines }, current.matches);
  }
}
