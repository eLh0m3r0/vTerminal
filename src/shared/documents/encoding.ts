/**
 * Text file codec (SPEC §3.5): detects UTF-8 (with or without BOM) and UTF-16 LE/BE (BOM, or
 * BOM-less ASCII-range text), the dominant line ending, and binary content; decodes to an
 * editor string with `\n` line breaks and encodes back to exactly the detected form.
 *
 * Mixed line endings are normalised to the dominant one on save (the editor buffer has a single
 * line separator). Bytes that are not valid in the detected encoding make the result `lossy`:
 * the editor then opens the file read-only so saving can never corrupt it.
 */
export type TextEncodingName = 'utf8' | 'utf16le' | 'utf16be';
export type Eol = 'lf' | 'crlf' | 'cr';

export interface TextFormat {
  readonly encoding: TextEncodingName;
  /** A byte order mark is present (and written back on save). */
  readonly bom: boolean;
  readonly eol: Eol;
}

export interface DecodedText extends TextFormat {
  readonly kind: 'text';
  /** Content with `\n` line breaks. */
  readonly text: string;
  readonly lossy: boolean;
}

export type DecodedContent = DecodedText | { readonly kind: 'binary' };

/** How many leading bytes are inspected for binary / UTF-16 detection. */
const SAMPLE_BYTES = 64 * 1024;

const EOL_TEXT: Readonly<Record<Eol, string>> = { lf: '\n', crlf: '\r\n', cr: '\r' };

interface Bom {
  readonly encoding: TextEncodingName;
  readonly length: number;
}

function detectBom(bytes: Uint8Array): Bom | null {
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf)
    return { encoding: 'utf8', length: 3 };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { encoding: 'utf16le', length: 2 };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { encoding: 'utf16be', length: 2 };
  return null;
}

/**
 * BOM-less UTF-16 of mostly ASCII-range text has a zero byte in (almost) every other position
 * and none in the others; anything else with zero bytes is binary.
 */
function detectBomlessUtf16(sample: Uint8Array): TextEncodingName | null {
  if (sample.length < 16) return null;
  let evenZeros = 0;
  let oddZeros = 0;
  for (let i = 0; i + 1 < sample.length; i += 2) {
    if (sample[i] === 0) evenZeros++;
    if (sample[i + 1] === 0) oddZeros++;
  }
  const pairs = Math.floor(sample.length / 2);
  if (oddZeros / pairs > 0.9 && evenZeros === 0) return 'utf16le';
  if (evenZeros / pairs > 0.9 && oddZeros === 0) return 'utf16be';
  return null;
}

/** Control bytes that never appear in text (allowed: \b \t \n \v \f \r and ESC). */
function isSuspiciousControl(byte: number): boolean {
  return (
    byte < 0x20 &&
    byte !== 0x08 &&
    byte !== 0x09 &&
    byte !== 0x0a &&
    byte !== 0x0b &&
    byte !== 0x0c &&
    byte !== 0x0d &&
    byte !== 0x1b
  );
}

/** True for content that must not be opened as text. */
export function looksBinary(sample: Uint8Array): boolean {
  let suspicious = 0;
  for (const byte of sample) {
    if (byte === 0) return true;
    if (isSuspiciousControl(byte)) suspicious++;
  }
  return sample.length > 0 && suspicious / sample.length > 0.1;
}

/** Dominant line ending of a text (ties and texts without breaks count as `lf`). */
export function detectEol(text: string): Eol {
  let crlf = 0;
  let lf = 0;
  let cr = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 13) {
      if (text.charCodeAt(i + 1) === 10) {
        crlf++;
        i++;
      } else cr++;
    } else if (code === 10) lf++;
  }
  if (crlf > lf && crlf >= cr) return 'crlf';
  if (cr > lf && cr > crlf) return 'cr';
  return 'lf';
}

export function normalizeEol(text: string): string {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

function decodeWith(
  encoding: TextEncodingName,
  bytes: Uint8Array,
): { text: string; lossy: boolean } {
  const label = encoding === 'utf8' ? 'utf-8' : encoding === 'utf16le' ? 'utf-16le' : 'utf-16be';
  try {
    return {
      text: new TextDecoder(label, { fatal: true, ignoreBOM: true }).decode(bytes),
      lossy: false,
    };
  } catch {
    return { text: new TextDecoder(label, { ignoreBOM: true }).decode(bytes), lossy: true };
  }
}

export function decodeContent(bytes: Uint8Array): DecodedContent {
  const bom = detectBom(bytes);
  let encoding: TextEncodingName;
  let body: Uint8Array;
  if (bom) {
    encoding = bom.encoding;
    body = bytes.subarray(bom.length);
  } else {
    const sample = bytes.subarray(0, SAMPLE_BYTES);
    const utf16 = detectBomlessUtf16(sample);
    if (utf16) encoding = utf16;
    else if (looksBinary(sample)) return { kind: 'binary' };
    else encoding = 'utf8';
    body = bytes;
  }
  const { text, lossy } = decodeWith(encoding, body);
  return {
    kind: 'text',
    text: normalizeEol(text),
    encoding,
    bom: bom !== null,
    eol: detectEol(text),
    lossy,
  };
}

function utf16Bytes(text: string, littleEndian: boolean, bom: boolean): Uint8Array {
  const offset = bom ? 2 : 0;
  const out = new Uint8Array(offset + text.length * 2);
  const view = new DataView(out.buffer);
  if (bom) view.setUint16(0, 0xfeff, littleEndian);
  for (let i = 0; i < text.length; i++)
    view.setUint16(offset + i * 2, text.charCodeAt(i), littleEndian);
  return out;
}

/** Encodes editor text (with `\n` breaks) in the given format. */
export function encodeText(text: string, format: TextFormat): Uint8Array {
  const withEol = format.eol === 'lf' ? text : text.replaceAll('\n', EOL_TEXT[format.eol]);
  switch (format.encoding) {
    case 'utf8': {
      const encoded = new TextEncoder().encode(withEol);
      if (!format.bom) return encoded;
      const out = new Uint8Array(encoded.length + 3);
      out.set([0xef, 0xbb, 0xbf]);
      out.set(encoded, 3);
      return out;
    }
    case 'utf16le':
      return utf16Bytes(withEol, true, format.bom);
    case 'utf16be':
      return utf16Bytes(withEol, false, format.bom);
  }
}

/** Short display label, e.g. "UTF-8", "UTF-8 with BOM", "UTF-16 LE". */
export function encodingLabel(format: Pick<TextFormat, 'encoding' | 'bom'>): string {
  const base =
    format.encoding === 'utf8'
      ? 'UTF-8'
      : format.encoding === 'utf16le'
        ? 'UTF-16 LE'
        : 'UTF-16 BE';
  return format.bom && format.encoding === 'utf8' ? `${base} BOM` : base;
}

export function eolLabel(eol: Eol): string {
  return eol === 'lf' ? 'LF' : eol === 'crlf' ? 'CRLF' : 'CR';
}
