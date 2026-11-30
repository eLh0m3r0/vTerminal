import { describe, expect, it } from 'vitest';
import {
  globFilter,
  grepResults,
  matchRanges,
} from '../../../src/main/services/search/grepResults';
import { splitGlobs } from '../../../src/main/services/search/ripgrep';

const plain = { text: 'a.b', caseSensitive: false, wholeWord: false, regex: false };

describe('grep fallback results', () => {
  it('locates literal, case-insensitive, whole-word and regex matches', () => {
    expect(matchRanges('xa.bxA.B', plain)).toEqual([
      [1, 4],
      [5, 8],
    ]);
    expect(matchRanges('xa.bxA.B', { ...plain, caseSensitive: true })).toEqual([[1, 4]]);
    expect(matchRanges('need needle', { ...plain, text: 'need', wholeWord: true })).toEqual([
      [0, 4],
    ]);
    expect(matchRanges('a1 a22', { ...plain, text: 'a[0-9]+', regex: true })).toEqual([
      [0, 2],
      [3, 6],
    ]);
    // Patterns JavaScript cannot compile still list the line, just unhighlighted.
    expect(matchRanges('x', { ...plain, text: '(', regex: true })).toEqual([]);
  });

  it('groups lines by absolute path', () => {
    expect(
      grepResults(
        '/srv/app',
        [
          { path: 'src/a.ts', line: 3, text: 'let a.b = 1' },
          { path: 'src/a.ts', line: 9, text: 'A.B' },
          { path: 'b.ts', line: 1, text: 'none here' },
        ],
        plain,
      ),
    ).toEqual([
      {
        path: '/srv/app/src/a.ts',
        lines: [
          { line: 3, column: 5, text: 'let a.b = 1', ranges: [[4, 7]] },
          { line: 9, column: 1, text: 'A.B', ranges: [[0, 3]] },
        ],
      },
      { path: '/srv/app/b.ts', lines: [{ line: 1, column: 1, text: 'none here', ranges: [] }] },
    ]);
    expect(grepResults('/', [{ path: 'x', line: 1, text: 'a.b' }], plain)[0]?.path).toBe('/x');
  });

  it('applies include/exclude globs the way ripgrep does (grep cannot)', () => {
    const paths = [
      'src/a.ts',
      'src/lib/b.ts',
      'docs/src/c.md',
      'dist/out.js',
      'node_modules/x/index.js',
      'README.md',
      'a.test.ts',
    ];
    const kept = (include: string, exclude: string): string[] => {
      const filter = globFilter(splitGlobs(include), splitGlobs(exclude));
      return filter ? paths.filter(filter) : paths;
    };
    expect(kept('', '')).toEqual(paths);
    expect(kept('*.ts', '')).toEqual(['src/a.ts', 'src/lib/b.ts', 'a.test.ts']);
    expect(kept('src', '')).toEqual(['src/a.ts', 'src/lib/b.ts', 'docs/src/c.md']);
    expect(kept('src/lib', '')).toEqual(['src/lib/b.ts']);
    expect(kept('/src/**/*.ts', '')).toEqual(['src/a.ts', 'src/lib/b.ts']);
    expect(kept('{README,docs}*', '')).toEqual(['docs/src/c.md', 'README.md']);
    expect(kept('', 'dist, node_modules')).toEqual([
      'src/a.ts',
      'src/lib/b.ts',
      'docs/src/c.md',
      'README.md',
      'a.test.ts',
    ]);
    expect(kept('*.ts', '*.test.ts, lib')).toEqual(['src/a.ts']);
    expect(kept('[!s]*.md', '')).toEqual(['docs/src/c.md', 'README.md']);
  });
});
