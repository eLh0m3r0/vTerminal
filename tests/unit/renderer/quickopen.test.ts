import { describe, expect, it } from 'vitest';
import { minimalChange } from '@shared/documents/sync';
import { fuzzyMatch, highlightRuns } from '../../../src/renderer/components/palette/fuzzy';
import { parseQuickOpenQuery } from '../../../src/renderer/features/quickopen/query';
import { rankEntries, type QuickOpenEntry } from '../../../src/renderer/features/quickopen/rank';
import {
  flattenResults,
  lineParts,
  matchCount,
  parentRow,
} from '../../../src/renderer/features/search/results';

function file(label: string, recent: number | null = null): QuickOpenEntry {
  return {
    kind: 'file',
    key: label,
    path: `/root/${label}`,
    label,
    lower: label.toLowerCase(),
    recent,
  };
}

const labels = (entries: readonly QuickOpenEntry[], query: string): string[] =>
  rankEntries(entries, query).map((ranked) => ranked.entry.label);

describe('fuzzyMatch', () => {
  it('requires the query as a subsequence, case-insensitively', () => {
    expect(fuzzyMatch('abc', 'a/b/c')).not.toBeNull();
    expect(fuzzyMatch('ABC', 'aXbXc')).not.toBeNull();
    expect(fuzzyMatch('acb', 'abc')).toBeNull();
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, positions: [] });
  });

  it('treats a top-level file like any other path (its whole name is the file name)', () => {
    const top = fuzzyMatch('read', 'README.md', undefined, true)?.score ?? 0;
    const nested = fuzzyMatch('read', 'docs/README-old.md', undefined, true)?.score ?? 0;
    expect(top).toBeGreaterThan(nested);
  });

  it('prefers a placement inside the file name', () => {
    const match = fuzzyMatch('app', 'src/apple/pp/app.ts');
    expect(match?.positions).toEqual([13, 14, 15]);
  });

  it('scores word starts, consecutive runs and file names higher', () => {
    const score = (query: string, target: string): number =>
      fuzzyMatch(query, target)?.score ?? -Infinity;
    expect(score('main', 'src/main.ts')).toBeGreaterThan(score('main', 'src/domain/alpha_in.ts'));
    expect(score('ui', 'src/UserInfo.ts')).toBeGreaterThan(score('ui', 'src/build.ts'));
    expect(score('rd', 'README.md')).toBeLessThan(score('rd', 'readme/Rd.md'));
  });

  it('splits labels into highlight runs', () => {
    expect(highlightRuns('abcd', [0, 1, 3])).toEqual([
      { text: 'ab', match: true },
      { text: 'c', match: false },
      { text: 'd', match: true },
    ]);
    expect(highlightRuns('', [])).toEqual([]);
  });
});

describe('parseQuickOpenQuery', () => {
  it('splits path:line[:col]', () => {
    expect(parseQuickOpenQuery('src/a.ts:12')).toEqual({ query: 'src/a.ts', line: 12 });
    expect(parseQuickOpenQuery(' a.ts:3:9 ')).toEqual({ query: 'a.ts', line: 3, column: 9 });
    expect(parseQuickOpenQuery(':42')).toEqual({ query: '', line: 42 });
    expect(parseQuickOpenQuery('plain')).toEqual({ query: 'plain' });
    expect(parseQuickOpenQuery('a:0')).toEqual({ query: 'a' });
  });
});

describe('rankEntries', () => {
  const entries = [
    file('src/components/Button.tsx'),
    file('src/main.ts'),
    file('docs/main-notes.md', 3),
    file('test/main.test.ts'),
    { kind: 'workspace', key: 'w', label: 'mainframe', lower: 'mainframe', detail: '/w' } as const,
    { kind: 'tab', key: 't', label: 'zsh', lower: 'zsh', detail: '' } as const,
  ];

  it('shows recent files and navigation entries for an empty query, recent files first', () => {
    expect(labels([...entries, file('b.ts', 0)], '')).toEqual([
      'b.ts',
      'docs/main-notes.md',
      'zsh',
      'mainframe',
    ]);
  });

  it('ranks the best match first and boosts recent files', () => {
    expect(labels(entries, 'main').slice(0, 2)).toEqual(['docs/main-notes.md', 'src/main.ts']);
    expect(labels(entries, 'btn')).toEqual(['src/components/Button.tsx']);
    expect(labels(entries, 'mainfr')).toEqual(['mainframe']);
    expect(labels(entries, 'qqq')).toEqual([]);
  });

  it('ranks 50 000 paths fast enough for every keystroke', () => {
    const many: QuickOpenEntry[] = [];
    for (let i = 0; i < 50_000; i++)
      many.push(file(`packages/pkg${i % 400}/src/module${i}/index${i % 7}.ts`));
    many.push(file('packages/special/src/QuickOpenPalette.tsx'));
    const started = performance.now();
    const ranked = rankEntries(many, 'qop');
    const elapsed = performance.now() - started;
    expect(ranked[0]?.entry.label).toBe('packages/special/src/QuickOpenPalette.tsx');
    console.log(`quick open: ranked 50 000 paths in ${elapsed.toFixed(1)} ms`);
    expect(elapsed).toBeLessThan(250);
  });
});

describe('search result rows', () => {
  const files = [
    {
      path: '/w/a.ts',
      lines: [
        {
          line: 1,
          column: 1,
          text: 'needle needle',
          ranges: [
            [0, 6],
            [7, 13],
          ] as [number, number][],
        },
        { line: 9, column: 3, text: '  needle', ranges: [[2, 8]] as [number, number][] },
      ],
    },
    {
      path: '/w/b.ts',
      lines: [{ line: 2, column: 1, text: 'needle', ranges: [[0, 6]] as [number, number][] }],
    },
  ];

  it('flattens files and lines, honouring collapsed files', () => {
    const rows = flattenResults(files, new Set());
    expect(
      rows.map((row) =>
        row.kind === 'file' ? `F ${row.path} ${row.matches}` : `L ${row.line.line}`,
      ),
    ).toEqual(['F /w/a.ts 3', 'L 1', 'L 9', 'F /w/b.ts 1', 'L 2']);
    expect(parentRow(rows, 2)).toBe(0);
    expect(parentRow(rows, 4)).toBe(3);
    expect(flattenResults(files, new Set(['/w/a.ts'])).length).toBe(3);
    expect(matchCount(files[0] as (typeof files)[number])).toBe(3);
  });

  it('splits a line into highlighted parts', () => {
    expect(lineParts({ line: 1, column: 1, text: 'a needle b', ranges: [[2, 8]] })).toEqual([
      { text: 'a ', match: false },
      { text: 'needle', match: true },
      { text: ' b', match: false },
    ]);
  });
});

describe('minimalChange', () => {
  it('replaces only the differing middle', () => {
    expect(minimalChange('hello world', 'hello brave world')).toEqual({
      from: 6,
      to: 6,
      insert: 'brave ',
    });
    expect(minimalChange('abc', 'abc')).toBeNull();
    expect(minimalChange('abc', '')).toEqual({ from: 0, to: 3, insert: '' });
    expect(minimalChange('aaa', 'aa')).toEqual({ from: 2, to: 3, insert: '' });
  });
});
