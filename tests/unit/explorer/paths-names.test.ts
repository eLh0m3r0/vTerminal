import { describe, expect, it } from 'vitest';
import { copyName, isSymlinkCycle, labelledName, nameSet } from '@shared/explorer/names';
import {
  ancestors,
  basename,
  dirname,
  isInside,
  isSameOrInside,
  join,
  nameProblem,
  outermost,
  rebase,
  relativeTo,
  splitExtension,
} from '@shared/explorer/paths';

describe('paths', () => {
  it('splits and joins POSIX paths', () => {
    expect(dirname('/a/b/c')).toBe('/a/b');
    expect(dirname('/a')).toBe('/');
    expect(dirname('/')).toBe('/');
    expect(basename('/a/b/c.txt')).toBe('c.txt');
    expect(basename('/')).toBe('/');
    expect(join('/', 'a')).toBe('/a');
    expect(join('/a', 'b c')).toBe('/a/b c');
  });

  it('decides containment without prefix confusion', () => {
    expect(isInside('/a/b', '/a')).toBe(true);
    expect(isInside('/ab', '/a')).toBe(false);
    expect(isInside('/a', '/a')).toBe(false);
    expect(isSameOrInside('/a', '/a')).toBe(true);
    expect(isInside('/x', '/')).toBe(true);
    expect(isInside('/', '/')).toBe(false);
  });

  it('computes relative paths and rebases', () => {
    expect(relativeTo('/r/a/b', '/r')).toBe('a/b');
    expect(relativeTo('/r', '/r')).toBe('');
    expect(relativeTo('/other', '/r')).toBeNull();
    expect(relativeTo('/a', '/')).toBe('a');
    expect(rebase('/r/a/b', '/r/a', '/r/z')).toBe('/r/z/b');
    expect(rebase('/r/a', '/r/a', '/r/z')).toBe('/r/z');
  });

  it('lists ancestors from the root down', () => {
    expect(ancestors('/a/b/c')).toEqual(['/', '/a', '/a/b']);
    expect(ancestors('/')).toEqual([]);
  });

  it('splits extensions like Finder', () => {
    expect(splitExtension('report.final.pdf')).toEqual({ stem: 'report.final', extension: '.pdf' });
    expect(splitExtension('.env')).toEqual({ stem: '.env', extension: '' });
    expect(splitExtension('Makefile')).toEqual({ stem: 'Makefile', extension: '' });
    expect(splitExtension('trailing.')).toEqual({ stem: 'trailing.', extension: '' });
  });

  it('keeps only the outermost of nested paths', () => {
    expect(outermost(['/a/b', '/a', '/c', '/a/b/c', '/c'])).toEqual(['/a', '/c']);
    expect(outermost(['/ab', '/a'])).toEqual(['/a', '/ab']);
  });

  it('validates names', () => {
    expect(nameProblem('ok.txt')).toBeNull();
    expect(nameProblem('  leading space is allowed')).toBeNull();
    expect(nameProblem('')).toBe('empty');
    expect(nameProblem('   ')).toBe('empty');
    expect(nameProblem('a/b')).toBe('slash');
    expect(nameProblem('.')).toBe('dots');
    expect(nameProblem('..')).toBe('dots');
    expect(nameProblem('line\nbreak')).toBe('control');
    expect(nameProblem('x'.repeat(255))).toBeNull();
    expect(nameProblem('x'.repeat(256))).toBe('tooLong');
    // 255 bytes, not characters: "č" is two bytes in UTF-8.
    expect(nameProblem('č'.repeat(128))).toBe('tooLong');
  });
});

describe('copy names', () => {
  const taken = (...names: string[]) => nameSet(names);

  it('follows Finder: "name copy", then "name copy 2", …', () => {
    expect(copyName('report.txt', false, taken('report.txt'))).toBe('report copy.txt');
    expect(copyName('report.txt', false, taken('report.txt', 'report copy.txt'))).toBe(
      'report copy 2.txt',
    );
    expect(
      copyName(
        'report.txt',
        false,
        taken('report copy.txt', 'report copy 2.txt', 'report copy 3.txt'),
      ),
    ).toBe('report copy 4.txt');
  });

  it('continues an existing copy series instead of nesting "copy copy"', () => {
    expect(copyName('report copy.txt', false, taken())).toBe('report copy 2.txt');
    expect(copyName('report copy 7.txt', false, taken())).toBe('report copy 8.txt');
  });

  it('keeps dots in folder names and handles dot-files', () => {
    expect(copyName('my.app', true, taken())).toBe('my.app copy');
    expect(copyName('.env', false, taken())).toBe('.env copy');
  });

  it('compares case- and normalisation-insensitively', () => {
    expect(copyName('a.txt', false, taken('A COPY.TXT'))).toBe('a copy 2.txt');
    // "é" composed vs decomposed (macOS file names arrive decomposed).
    expect(nameSet(['café'])('café')).toBe(true);
  });
});

describe('labelled names', () => {
  const taken = (...names: string[]) => nameSet(names);

  it('labels kept versions visibly, numbered, within 255 bytes', () => {
    const label = 'vTerminal backup';
    expect(labelledName('report.txt', false, label, taken())).toBe('report (vTerminal backup).txt');
    expect(labelledName('report.txt', false, label, taken('report (vTerminal backup).txt'))).toBe(
      'report (vTerminal backup 2).txt',
    );
    expect(labelledName('my.app', true, label, taken())).toBe('my.app (vTerminal backup)');
    const long = labelledName(`${'č'.repeat(127)}.md`, false, label, taken());
    expect(new TextEncoder().encode(long).byteLength).toBeLessThanOrEqual(255);
    expect(long.endsWith(' (vTerminal backup).md')).toBe(true);
  });
});

describe('symlink cycles', () => {
  it('detects links to the containing folder or an ancestor', () => {
    expect(isSymlinkCycle('/r/a', '/r/a')).toBe(true);
    expect(isSymlinkCycle('/r', '/r/a/b')).toBe(true);
    expect(isSymlinkCycle('/', '/r')).toBe(true);
    expect(isSymlinkCycle('/r/b', '/r/a')).toBe(false);
    expect(isSymlinkCycle('/r/a/b', '/r/a')).toBe(false);
    expect(isSymlinkCycle('/r/ab', '/r/a')).toBe(false);
  });
});
