import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { SearchFileResult, SearchQuery } from '@shared/ipc/services/search';
import {
  MAX_LINE_RANGES,
  MAX_PREVIEW,
  MAX_RECORD_CHARS,
  previewLine,
  RgJsonParser,
  utf16Offset,
  utf16Offsets,
} from '../../../src/main/services/search/rgJson';
import {
  bundledRgPath,
  fileListArgs,
  searchArgs,
  splitGlobs,
  stripDotSlash,
} from '../../../src/main/services/search/ripgrep';

const query: SearchQuery = {
  text: 'needle',
  caseSensitive: false,
  wholeWord: false,
  regex: false,
  include: '',
  exclude: '',
  useIgnoreFiles: true,
};

const begin = (path: string): string =>
  JSON.stringify({ type: 'begin', data: { path: { text: path } } });
const end = (path: string): string =>
  JSON.stringify({ type: 'end', data: { path: { text: path } } });
const match = (path: string, line: number, text: string, subs: [number, number][]): string =>
  JSON.stringify({
    type: 'match',
    data: {
      path: { text: path },
      lines: { text },
      line_number: line,
      absolute_offset: 0,
      submatches: subs.map(([start, finish]) => ({ match: { text: '' }, start, end: finish })),
    },
  });

function parse(chunks: string[]): { files: SearchFileResult[]; counts: number[] } {
  const files: SearchFileResult[] = [];
  const counts: number[] = [];
  const parser = new RgJsonParser({
    resolvePath: (path) => `/root/${stripDotSlash(path)}`,
    onFile: (file, count) => {
      files.push(file);
      counts.push(count);
    },
  });
  for (const chunk of chunks) parser.push(chunk);
  parser.end();
  return { files, counts };
}

describe('RgJsonParser', () => {
  it('groups matches per file and converts byte offsets to UTF-16 offsets', () => {
    const output = [
      begin('./src/a.ts'),
      // "č" is 2 UTF-8 bytes, "😀" is 4 bytes / 2 UTF-16 units.
      match('./src/a.ts', 3, 'čau needle 😀 needle\n', [
        [5, 11],
        [17, 23],
      ]),
      end('./src/a.ts'),
      begin('./b.md'),
      match('./b.md', 1, 'needle\r\n', [[0, 6]]),
      end('./b.md'),
      JSON.stringify({ type: 'summary', data: {} }),
    ].join('\n');
    // Split at arbitrary points: the parser must buffer partial lines.
    const { files, counts } = parse([
      output.slice(0, 37),
      output.slice(37, 200),
      output.slice(200),
    ]);
    expect(files).toEqual([
      {
        path: '/root/src/a.ts',
        lines: [
          {
            line: 3,
            column: 5,
            text: 'čau needle 😀 needle',
            ranges: [
              [4, 10],
              [14, 20],
            ],
          },
        ],
      },
      { path: '/root/b.md', lines: [{ line: 1, column: 1, text: 'needle', ranges: [[0, 6]] }] },
    ]);
    expect(counts).toEqual([2, 1]);
    const [first] = files;
    const range = first?.lines[0]?.ranges[1];
    expect(range && first.lines[0]?.text.slice(range[0], range[1])).toBe('needle');
  });

  it('decodes non-UTF-8 lines reported as base64 bytes', () => {
    const bytesLine = JSON.stringify({
      type: 'match',
      data: {
        path: { text: './x' },
        lines: { bytes: btoa(String.fromCharCode(0x61, 0xff, 0x62, 0x0a)) },
        line_number: 1,
        submatches: [{ start: 2, end: 3 }],
      },
    });
    const { files } = parse([`${begin('./x')}\n${bytesLine}\n${end('./x')}\n`]);
    expect(files[0]?.lines[0]).toEqual({ line: 1, column: 3, text: 'a�b', ranges: [[2, 3]] });
  });

  it('ignores garbage lines and files without matches', () => {
    const { files } = parse([`not json\n${begin('./empty')}\n${end('./empty')}\n`]);
    expect(files).toEqual([]);
  });

  it('computes UTF-16 offsets', () => {
    const bytes = new TextEncoder().encode('ž😀a');
    expect(utf16Offset(bytes, 2)).toBe(1);
    expect(utf16Offset(bytes, 6)).toBe(3);
  });

  it('shortens long lines around the first match', () => {
    const long = `${'x'.repeat(1000)}needle${'y'.repeat(1000)}`;
    const preview = previewLine(long, [[1000, 1006]]);
    expect(preview.text.length).toBeLessThanOrEqual(MAX_PREVIEW + 2);
    expect(preview.text.startsWith('…')).toBe(true);
    const [range] = preview.ranges;
    expect(range && preview.text.slice(range[0], range[1])).toBe('needle');
    expect(previewLine('short', [[0, 5]])).toEqual({ text: 'short', ranges: [[0, 5]] });
  });
});

describe('RgJsonParser on huge lines (review #11)', () => {
  /** One "minified" line with many matches of "a" (multi-byte characters in between). */
  function hugeLine(occurrences: number): { text: string; subs: [number, number][] } {
    const unit = 'é=a;';
    const text = `${unit.repeat(occurrences)}\n`;
    const unitBytes = new TextEncoder().encode(unit).length;
    const subs = Array.from(
      { length: occurrences },
      (_, i) => [i * unitBytes + 3, i * unitBytes + 4] as [number, number],
    );
    return { text, subs };
  }

  function chunked(output: string, size: number): string[] {
    const chunks: string[] = [];
    for (let i = 0; i < output.length; i += size) chunks.push(output.slice(i, i + size));
    return chunks;
  }

  it('scans an oversized record instead of parsing it, at any chunk size', () => {
    const { text, subs } = hugeLine(60_000);
    const record = match('./min.js', 7, text, subs);
    expect(record.length).toBeGreaterThan(MAX_RECORD_CHARS);
    const output = `${begin('./min.js')}\n${record}\n${end('./min.js')}\n${begin('./b')}\n${match('./b', 2, 'a\n', [[0, 1]])}\n${end('./b')}\n`;
    for (const size of [65_536, 4099, 977, 13]) {
      const { files, counts } = parse(chunked(output, size));
      expect(counts, `chunk ${size}`).toEqual([60_000, 1]);
      const line = files[0]?.lines[0];
      expect(line?.line).toBe(7);
      expect(line?.column).toBe(3);
      expect(line?.text.length).toBeLessThanOrEqual(MAX_PREVIEW + 2);
      expect(line?.ranges.length).toBeGreaterThan(0);
      for (const [start, finish] of line?.ranges ?? [])
        expect(line?.text.slice(start, finish)).toBe('a');
      expect(files[1]).toEqual({
        path: '/root/b',
        lines: [{ line: 2, column: 1, text: 'a', ranges: [[0, 1]] }],
      });
    }
  });

  it('stops at the match limit in the middle of a line and keeps a bounded number of ranges', () => {
    const { text, subs } = hugeLine(60_000);
    const files: SearchFileResult[] = [];
    const counts: number[] = [];
    let limits = 0;
    const parser = new RgJsonParser({
      resolvePath: (path) => path,
      onFile: (file, count) => {
        files.push(file);
        counts.push(count);
      },
      maxMatches: 10_000,
      onLimit: () => (limits += 1),
    });
    const output = `${begin('a')}\n${match('a', 1, text, subs)}\n${end('a')}\n${begin('b')}\n${match('b', 1, 'a\n', [[0, 1]])}\n`;
    for (const chunk of chunked(output, 65_536)) parser.push(chunk);
    parser.end();
    expect(limits).toBe(1);
    expect(parser.limited).toBe(true);
    expect(counts).toEqual([10_000]);
    expect(files.map((file) => file.path)).toEqual(['a']);
    expect(files[0]?.lines[0]?.ranges.length).toBeLessThanOrEqual(MAX_LINE_RANGES);
  });

  it('applies the limit across ordinary records too', () => {
    const files: number[] = [];
    const parser = new RgJsonParser({
      resolvePath: (path) => path,
      onFile: (_file, count) => files.push(count),
      maxMatches: 3,
    });
    const lines = [
      begin('a'),
      match('a', 1, 'aa\n', [
        [0, 1],
        [1, 2],
      ]),
      match('a', 2, 'aa\n', [
        [0, 1],
        [1, 2],
      ]),
    ];
    parser.push(`${lines.join('\n')}\n${end('a')}\n`);
    parser.end();
    expect(files).toEqual([3]);
  });

  it('converts many offsets in one pass, like decoding each prefix', () => {
    const text = 'ž😀a\u00ff€x';
    const bytes = new Uint8Array([...new TextEncoder().encode(text), 0xff, 0x41]);
    const offsets = Array.from({ length: bytes.length + 1 }, (_, i) => i);
    const decoded = offsets.map(
      (offset) => new TextDecoder().decode(bytes.subarray(0, offset)).length,
    );
    // Inside a multi-byte character the decoder counts a partial sequence; compare at boundaries.
    const boundaries = offsets.filter(
      (offset) => offset === bytes.length || ((bytes[offset] ?? 0) & 0xc0) !== 0x80,
    );
    expect(utf16Offsets(bytes, boundaries)).toEqual(boundaries.map((offset) => decoded[offset]));
  });

  it('counts ill-formed UTF-8 per maximal subpart, exactly like the decoder (round 2 Low)', () => {
    // CP1250 "článek": č = 0xE8 is a 3-byte lead, á = 0xE1 another one: E8 E1 is one bad part…
    const cp1250 = new Uint8Array([0xe8, 0xe1, 0x6e, 0x65, 0x6b]);
    expect(utf16Offsets(cp1250, [cp1250.length])).toEqual([
      new TextDecoder().decode(cp1250).length,
    ]);
    // …and E8 9A 65 ("čše" fragment) is one replacement plus "e", not two plus "e".
    const truncated = new Uint8Array([0x41, 0xe8, 0x9a, 0x65, 0x41]);
    expect(utf16Offsets(truncated, [1, 3, 4, 5])).toEqual([1, 2, 3, 4]);
    fc.assert(
      fc.property(
        fc.array(
          fc.oneof(fc.integer({ min: 0x00, max: 0x7f }), fc.integer({ min: 0x80, max: 0xff })),
          { maxLength: 40 },
        ),
        (values) => {
          const bytes = new Uint8Array(values);
          expect(utf16Offsets(bytes, [bytes.length])).toEqual([
            new TextDecoder().decode(bytes).length,
          ]);
        },
      ),
      { numRuns: 2000 },
    );
  });
});

describe('ripgrep arguments', () => {
  it('builds a fixed-string, case-insensitive search by default', () => {
    expect(searchArgs(query)).toEqual([
      '--json',
      '--no-config',
      '--hidden',
      '--no-require-git',
      '--glob',
      '!.git',
      '--max-count',
      '1000',
      '--max-filesize',
      '50M',
      '--ignore-case',
      '--fixed-strings',
      '--glob',
      '!*.vterm-tmp',
      '--regexp',
      'needle',
      '--',
      '.',
    ]);
  });

  it('maps every option', () => {
    const args = searchArgs({
      ...query,
      text: '-rf foo(',
      caseSensitive: true,
      wholeWord: true,
      regex: true,
      include: 'src, *.ts',
      exclude: 'dist',
      useIgnoreFiles: false,
    });
    expect(args).toContain('--case-sensitive');
    expect(args).toContain('--word-regexp');
    expect(args).not.toContain('--fixed-strings');
    expect(args).toContain('--no-ignore');
    // A pattern that looks like an option is still a pattern.
    expect(args.slice(args.indexOf('--regexp'), args.indexOf('--regexp') + 2)).toEqual([
      '--regexp',
      '-rf foo(',
    ]);
    const globs = args.flatMap((arg, i) => (arg === '--glob' ? [args[i + 1]] : []));
    // Work-in-progress siblings last: no include glob can bring them back.
    expect(globs).toEqual(['!.git', 'src', 'src/**', '*.ts', '!dist', '!dist/**', '!*.vterm-tmp']);
  });

  it('splits glob lists', () => {
    expect(splitGlobs(' a/b/ , *.md,,{x,y}.ts')).toEqual(['a/b/', 'a/b/**', '*.md', '{x,y}.ts']);
    expect(splitGlobs('')).toEqual([]);
  });

  it('lists files without config, VCS folders and work-in-progress siblings', () => {
    expect(fileListArgs()).toEqual([
      '--files',
      '--no-config',
      '--hidden',
      '--no-require-git',
      '--glob',
      '!.git',
      '--glob',
      '!*.vterm-tmp',
      '--',
      '.',
    ]);
  });

  it('runs the unpacked binary inside the packaged app', () => {
    expect(
      bundledRgPath(
        '/Applications/vTerminal.app/Contents/Resources/app.asar/node_modules/@vscode/ripgrep-darwin-arm64/bin/rg',
      ),
    ).toBe(
      '/Applications/vTerminal.app/Contents/Resources/app.asar.unpacked/node_modules/@vscode/ripgrep-darwin-arm64/bin/rg',
    );
    expect(bundledRgPath('/repo/node_modules/x/bin/rg')).toBe('/repo/node_modules/x/bin/rg');
  });
});
