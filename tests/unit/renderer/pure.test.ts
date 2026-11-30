import { describe, expect, it } from 'vitest';
import { EDGE_FRACTION, dropZoneAt, zoneRect } from '../../../src/renderer/features/panes/dropZone';
import {
  findPathCandidates,
  resolveCandidatePath,
} from '../../../src/renderer/features/terminal/pathLinks';
import { basename, tildify } from '../../../src/renderer/workbench/paths';

const paths = (text: string): string[] =>
  findPathCandidates(text).map((c) => text.slice(c.start, c.end));

describe('findPathCandidates', () => {
  it('finds absolute, relative, home and dotted paths', () => {
    expect(paths('see /usr/local/bin/node and ./src/main.ts or ../x/y and ~/notes.md')).toEqual([
      '/usr/local/bin/node',
      './src/main.ts',
      '../x/y',
      '~/notes.md',
    ]);
    expect(paths('src/renderer/app.tsx')).toEqual(['src/renderer/app.tsx']);
  });

  it('parses line and column suffixes', () => {
    expect(findPathCandidates('src/a.ts:12:5 error')).toEqual([
      { start: 0, end: 13, path: 'src/a.ts', line: 12, column: 5 },
    ]);
    expect(findPathCandidates('at /x/y.js:7')).toEqual([
      { start: 3, end: 12, path: '/x/y.js', line: 7 },
    ]);
  });

  it('accepts bare file names only with a line number', () => {
    expect(findPathCandidates('main.ts:3')).toEqual([
      { start: 0, end: 9, path: 'main.ts', line: 3 },
    ]);
    expect(paths('main.ts')).toEqual([]);
    expect(paths('README:3')).toEqual([]);
  });

  it('ignores plain words, lone slashes and trailing punctuation', () => {
    expect(paths('hello world, nothing here')).toEqual([]);
    expect(paths('just / and //')).toEqual([]);
    expect(paths('Open src/a.ts.')).toEqual(['src/a.ts']);
    expect(paths('files: a/b, c/d,')).toEqual(['a/b', 'c/d']);
  });

  it('never reports paths inside URLs', () => {
    expect(paths('visit https://example.com/path/to/page now')).toEqual([]);
    expect(paths('file:///tmp/x and /tmp/y')).toEqual(['/tmp/y']);
  });

  it('reports positions usable as columns', () => {
    const text = '  ~/a/b.txt:1';
    const [candidate] = findPathCandidates(text);
    expect(candidate?.start).toBe(2);
    expect(text.slice(candidate?.start, candidate?.end)).toBe('~/a/b.txt:1');
  });
});

describe('resolveCandidatePath', () => {
  it('resolves against cwd and home, normalising dot segments', () => {
    expect(resolveCandidatePath('src/a.ts', '/work/project', '/Users/me')).toBe(
      '/work/project/src/a.ts',
    );
    expect(resolveCandidatePath('./a/../b', '/w', '/h')).toBe('/w/b');
    expect(resolveCandidatePath('../../../x', '/w/p', '/h')).toBe('/x');
    expect(resolveCandidatePath('~/notes.md', '/w', '/Users/me')).toBe('/Users/me/notes.md');
    expect(resolveCandidatePath('/abs//double/./x', '/w', '/h')).toBe('/abs/double/x');
    expect(resolveCandidatePath('/', '/w', '/h')).toBe('/');
  });
});

describe('dropZoneAt', () => {
  const box = { left: 100, top: 50, width: 400, height: 200 };
  const band = Math.min(140, 200 * EDGE_FRACTION);

  it('returns the closest edge within the band, else centre', () => {
    expect(dropZoneAt(box, 300, 150)).toBe('center');
    expect(dropZoneAt(box, 105, 150)).toBe('left');
    expect(dropZoneAt(box, 495, 150)).toBe('right');
    expect(dropZoneAt(box, 300, 55)).toBe('top');
    expect(dropZoneAt(box, 300, 245)).toBe('bottom');
    expect(dropZoneAt(box, 100 + band, 150)).toBe('left');
    expect(dropZoneAt(box, 100 + band + 1, 150)).toBe('center');
  });

  it('picks the nearer edge in corners', () => {
    expect(dropZoneAt(box, 102, 60)).toBe('left');
    expect(dropZoneAt(box, 120, 52)).toBe('top');
  });

  it('caps the band on large panes', () => {
    const big = { left: 0, top: 0, width: 2000, height: 2000 };
    expect(dropZoneAt(big, 141, 1000)).toBe('center');
    expect(dropZoneAt(big, 139, 1000)).toBe('left');
  });

  it('zoneRect covers the matching half', () => {
    expect(zoneRect('left')).toEqual({ left: '0', top: '0', width: '50%', height: '100%' });
    expect(zoneRect('right')).toEqual({ left: '50%', top: '0', width: '50%', height: '100%' });
    expect(zoneRect('top')).toEqual({ left: '0', top: '0', width: '100%', height: '50%' });
    expect(zoneRect('bottom')).toEqual({ left: '0', top: '50%', width: '100%', height: '50%' });
    expect(zoneRect('center')).toEqual({ left: '0', top: '0', width: '100%', height: '100%' });
  });
});

describe('renderer path helpers', () => {
  it('basename', () => {
    expect(basename('/a/b/c')).toBe('c');
    expect(basename('/a/b/')).toBe('b');
    expect(basename('/')).toBe('/');
    expect(basename('name')).toBe('name');
  });

  it('tildify', () => {
    expect(tildify('/Users/me/x', '/Users/me')).toBe('~/x');
    expect(tildify('/Users/me', '/Users/me')).toBe('~');
    expect(tildify('/Users/meow', '/Users/me')).toBe('/Users/meow');
    expect(tildify('/tmp', '')).toBe('/tmp');
  });
});
