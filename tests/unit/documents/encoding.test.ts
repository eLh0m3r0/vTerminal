import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  decodeContent,
  detectEol,
  encodeText,
  encodingLabel,
  looksBinary,
  normalizeEol,
  type DecodedText,
  type TextFormat,
} from '@shared/documents/encoding';

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);
const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

function text(content: Uint8Array): DecodedText {
  const decoded = decodeContent(content);
  if (decoded.kind !== 'text') throw new Error('expected text');
  return decoded;
}

function utf16(textValue: string, littleEndian: boolean, bom: boolean): Uint8Array {
  const out = new Uint8Array((bom ? 2 : 0) + textValue.length * 2);
  const view = new DataView(out.buffer);
  if (bom) view.setUint16(0, 0xfeff, littleEndian);
  for (let i = 0; i < textValue.length; i++)
    view.setUint16((bom ? 2 : 0) + i * 2, textValue.charCodeAt(i), littleEndian);
  return out;
}

describe('decodeContent', () => {
  it('reads plain UTF-8 with LF', () => {
    expect(text(utf8('héllo\nwörld\n'))).toEqual({
      kind: 'text',
      text: 'héllo\nwörld\n',
      encoding: 'utf8',
      bom: false,
      eol: 'lf',
      lossy: false,
    });
  });

  it('detects and strips a UTF-8 BOM, keeping a second U+FEFF', () => {
    const decoded = text(bytes(0xef, 0xbb, 0xbf, ...utf8('﻿a')));
    expect(decoded.encoding).toBe('utf8');
    expect(decoded.bom).toBe(true);
    expect(decoded.text).toBe('﻿a');
  });

  it('detects UTF-16 LE and BE by BOM', () => {
    const le = text(utf16('Ahoj ěšč\r\nx', true, true));
    expect(le).toMatchObject({ encoding: 'utf16le', bom: true, eol: 'crlf', text: 'Ahoj ěšč\nx' });
    const be = text(utf16('Ahoj', false, true));
    expect(be).toMatchObject({ encoding: 'utf16be', bom: true, text: 'Ahoj' });
  });

  it('detects BOM-less UTF-16 of ASCII-range text', () => {
    expect(text(utf16('plain ascii text\n', true, false))).toMatchObject({
      encoding: 'utf16le',
      bom: false,
    });
    expect(text(utf16('plain ascii text\n', false, false))).toMatchObject({
      encoding: 'utf16be',
      bom: false,
    });
  });

  it('classifies NUL bytes and control-heavy content as binary', () => {
    expect(decodeContent(bytes(0x89, 0x50, 0x4e, 0x47, 0x00, 0x1a, 0x0a))).toEqual({
      kind: 'binary',
    });
    expect(decodeContent(utf8('abc\0def'))).toEqual({ kind: 'binary' });
    const controls = new Uint8Array(200).fill(0x01);
    expect(looksBinary(controls)).toBe(true);
    // Tabs, form feeds, ESC (ANSI logs) and backspaces are text.
    expect(looksBinary(utf8('a\tb\fc\x1b[31md\be\n'))).toBe(false);
    expect(looksBinary(new Uint8Array(0))).toBe(false);
  });

  it('marks invalid UTF-8 as lossy instead of failing', () => {
    const decoded = text(bytes(0x61, 0xff, 0xfe, 0x62, 0x0a));
    expect(decoded.lossy).toBe(true);
    expect(decoded.text).toBe('a��b\n');
  });

  it('treats an empty file as UTF-8 text with LF', () => {
    expect(text(new Uint8Array(0))).toMatchObject({ text: '', encoding: 'utf8', eol: 'lf' });
  });
});

describe('line endings', () => {
  it('detects the dominant line ending', () => {
    expect(detectEol('a\nb\nc')).toBe('lf');
    expect(detectEol('a\r\nb\r\nc\n')).toBe('crlf');
    expect(detectEol('a\rb\rc')).toBe('cr');
    expect(detectEol('no breaks')).toBe('lf');
    expect(detectEol('a\r\nb\n')).toBe('lf');
  });

  it('normalises every kind of break to LF', () => {
    expect(normalizeEol('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
    expect(normalizeEol('plain')).toBe('plain');
  });
});

/** Well-formed text with every kind of line break and some control characters. */
const textArbitrary = fc
  .array(
    fc.oneof(fc.string({ unit: 'grapheme' }), fc.constantFrom('\r\n', '\r', '\n', '\t', '\u001b')),
  )
  .map((parts) => parts.join(''));

describe('encodeText round trips', () => {
  const formats: TextFormat[] = [
    { encoding: 'utf8', bom: false, eol: 'lf' },
    { encoding: 'utf8', bom: true, eol: 'crlf' },
    { encoding: 'utf8', bom: false, eol: 'cr' },
    { encoding: 'utf16le', bom: true, eol: 'crlf' },
    { encoding: 'utf16be', bom: true, eol: 'lf' },
  ];

  it('writes back exactly the bytes that were read (uniform line endings)', () => {
    const samples = [
      utf8('line 1\nline 2\n'),
      bytes(0xef, 0xbb, 0xbf, ...utf8('x\r\ny\r\n')),
      utf16('a\r\nb', true, true),
      utf16('Žluťoučký kůň\n', false, true),
      utf16('ascii only\r\n', true, false),
    ];
    for (const sample of samples) {
      const decoded = text(sample);
      expect([...encodeText(decoded.text, decoded)]).toEqual([...sample]);
    }
  });

  it('decode(encode(text)) is the identity for any text in every format', () => {
    for (const format of formats) {
      fc.assert(
        fc.property(textArbitrary, (raw) => {
          // A leading U+FEFF in a BOM-less file is indistinguishable from a BOM.
          const value = normalizeEol(raw).replace(/^\uFEFF/, '');
          const decoded = decodeContent(encodeText(value, format));
          if (decoded.kind !== 'text') return value.length > 0 && !format.bom;
          return decoded.text === value && decoded.encoding === format.encoding;
        }),
        { numRuns: 200 },
      );
    }
  });

  it('applies the requested line ending', () => {
    expect(
      new TextDecoder().decode(encodeText('a\nb', { encoding: 'utf8', bom: false, eol: 'crlf' })),
    ).toBe('a\r\nb');
  });

  it('labels encodings for the status bar', () => {
    expect(encodingLabel({ encoding: 'utf8', bom: false })).toBe('UTF-8');
    expect(encodingLabel({ encoding: 'utf8', bom: true })).toBe('UTF-8 BOM');
    expect(encodingLabel({ encoding: 'utf16le', bom: true })).toBe('UTF-16 LE');
  });
});
