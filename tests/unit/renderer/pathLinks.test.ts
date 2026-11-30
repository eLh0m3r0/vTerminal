import { describe, expect, it } from 'vitest';
import {
  ExistenceCache,
  findPathCandidates,
  resolveCandidatePath,
} from '../../../src/renderer/features/terminal/pathLinks';

const linked = (text: string): string[] =>
  findPathCandidates(text).map((c) => text.slice(c.start, c.end));

describe('findPathCandidates (extended forms)', () => {
  it('reads quoted paths, with spaces, and their positions', () => {
    expect(findPathCandidates(`open "my dir/notes file.md":12:3 now`)).toEqual([
      { start: 5, end: 32, path: 'my dir/notes file.md', line: 12, column: 3 },
    ]);
    expect(findPathCandidates(`'~/a b/c.txt'`)).toEqual([
      { start: 0, end: 13, path: '~/a b/c.txt' },
    ]);
  });

  it('reads Python tracebacks', () => {
    expect(findPathCandidates('  File "/srv/app/main.py", line 42, in <module>')).toEqual([
      { start: 7, end: 34, path: '/srv/app/main.py', line: 42 },
    ]);
  });

  it('reads compiler positions in parentheses', () => {
    expect(findPathCandidates('src/a.ts(12,5): error TS2322')).toEqual([
      { start: 0, end: 14, path: 'src/a.ts', line: 12, column: 5 },
    ]);
    expect(findPathCandidates('main.c(7)')).toEqual([
      { start: 0, end: 9, path: 'main.c', line: 7 },
    ]);
  });

  it('does not report quoted prose or quoted paths inside other matches twice', () => {
    expect(linked(`he said "hello there" and 'ok'`)).toEqual([]);
    expect(linked(`"src/x.ts"`)).toEqual(['"src/x.ts"']);
    expect(linked(`" padded/path "`)).toEqual(['padded/path']);
  });

  it('resolves a bare ~', () => {
    expect(resolveCandidatePath('~', '/w', '/Users/me')).toBe('/Users/me');
  });
});

describe('ExistenceCache', () => {
  it('asks only for unknown or expired paths', async () => {
    const asked: string[][] = [];
    let now = 0;
    const cache = new ExistenceCache(
      (paths) => {
        asked.push([...paths]);
        return Promise.resolve(paths.map((path) => path.endsWith('.ts')));
      },
      1000,
      () => now,
    );
    expect(await cache.exists(['/a.ts', '/b.md', '/a.ts'])).toEqual([true, false, true]);
    expect(await cache.exists(['/a.ts', '/c.ts'])).toEqual([true, true]);
    now = 2000;
    expect(await cache.exists(['/a.ts'])).toEqual([true]);
    expect(asked).toEqual([['/a.ts', '/b.md'], ['/c.ts'], ['/a.ts']]);
  });
});
