import { describe, expect, it } from 'vitest';
import {
  buildDecorations,
  decorationFor,
  parsePorcelainV2,
  toSnapshot,
} from '@shared/explorer/git';

const z = (...records: string[]): string => `${records.join('\0')}\0`;

const SAMPLE = z(
  '# branch.oid 1234567890abcdef1234567890abcdef12345678',
  '# branch.head main',
  '# branch.upstream origin/main',
  '# branch.ab +1 -2',
  '1 .M N... 100644 100644 100644 aaaaaaa bbbbbbb src/app.ts',
  '1 A. N... 000000 100644 100644 0000000 ccccccc src/new file.ts',
  '1 D. N... 100644 000000 000000 ddddddd 0000000 old.txt',
  '1 .D N... 100644 100644 000000 ddddddd ddddddd gone.txt',
  '2 R. N... 100644 100644 100644 eeeeeee eeeeeee R100 docs/renamed.md',
  'docs/original.md',
  'u UU N... 100644 100644 100644 100644 fffffff fffffff fffffff conflict.txt',
  '? untracked.txt',
  '? fresh dir/',
  '! node_modules/',
  '! build/out.log',
);

describe('parsePorcelainV2', () => {
  it('parses branch headers and every record type', () => {
    const status = parsePorcelainV2(SAMPLE);
    expect(status.branch).toBe('main');
    expect(status.detached).toBe(false);
    expect(Object.fromEntries(status.changes)).toEqual({
      'src/app.ts': 'modified',
      'src/new file.ts': 'added',
      'old.txt': 'deleted',
      'gone.txt': 'deleted',
      'docs/renamed.md': 'renamed',
      'conflict.txt': 'conflicted',
      'untracked.txt': 'untracked',
      'fresh dir/': 'untracked',
    });
    expect(status.ignored).toEqual(['node_modules/', 'build/out.log']);
  });

  it('reports a detached HEAD by its short commit and handles a fresh repository', () => {
    const detached = parsePorcelainV2(z('# branch.oid abcdef1234567', '# branch.head (detached)'));
    expect(detached).toMatchObject({ branch: 'abcdef1', detached: true });
    const initial = parsePorcelainV2(z('# branch.oid (initial)', '# branch.head main', '? a'));
    expect(initial).toMatchObject({ branch: 'main', oid: null });
  });

  it('treats both-added / both-deleted as conflicts and keeps paths with spaces and newlines', () => {
    const status = parsePorcelainV2(
      z(
        '1 AA N... 000000 100644 100644 0000000 1111111 both added.txt',
        '1 .M N... 100644 100644 100644 1111111 1111111 line\nbreak.txt',
      ),
    );
    expect(status.changes.get('both added.txt')).toBe('conflicted');
    expect(status.changes.get('line\nbreak.txt')).toBe('modified');
  });

  it('copes with empty output', () => {
    expect(parsePorcelainV2('').changes.size).toBe(0);
  });
});

describe('toSnapshot', () => {
  it('maps repository paths onto the logical workspace root and drops outside paths', () => {
    const status = parsePorcelainV2(
      z(
        '# branch.head main',
        '1 .M N... 1 1 1 a a sub/x.ts',
        '1 .M N... 1 1 1 a a other/y.ts',
        '! sub/ignored/',
      ),
    );
    // The workspace is the repo's "sub" folder, opened through a symlink "/links/ws".
    const snapshot = toSnapshot(status, '/real/repo', '/real/repo/sub', '/links/ws');
    expect(snapshot.changes).toEqual({ '/links/ws/x.ts': 'modified' });
    expect(snapshot.ignored).toEqual(['/links/ws/ignored']);
    expect(snapshot).toMatchObject({ repo: true, branch: 'main', dirty: true, truncated: false });
  });
});

describe('decorations', () => {
  const status = parsePorcelainV2(SAMPLE);
  const snapshot = toSnapshot(status, '/r', '/r', '/r');
  const decorations = buildDecorations(snapshot, '/r');

  it('gives entries their own status and folders the strongest nested one', () => {
    expect(decorationFor(decorations, '/r/src/app.ts')).toEqual({
      code: 'modified',
      nested: false,
      ignored: false,
    });
    expect(decorationFor(decorations, '/r/src')).toEqual({
      code: 'modified',
      nested: true,
      ignored: false,
    });
    // The root contains a conflict: that wins over everything else.
    expect(decorationFor(decorations, '/r').code).toBe('conflicted');
    expect(decorationFor(decorations, '/r/docs').code).toBe('renamed');
  });

  it('inherits untracked and ignored from folders reported as a whole', () => {
    expect(decorationFor(decorations, '/r/fresh dir/a/b.txt')).toEqual({
      code: 'untracked',
      nested: false,
      ignored: false,
    });
    expect(decorationFor(decorations, '/r/node_modules/react/index.js').ignored).toBe(true);
    expect(decorationFor(decorations, '/r/build/out.log').ignored).toBe(true);
    expect(decorationFor(decorations, '/r/build/other.log').ignored).toBe(false);
    expect(decorationFor(decorations, '/r/clean.txt')).toEqual({
      code: null,
      nested: false,
      ignored: false,
    });
  });

  it('does not decorate files reached through an untracked symlink to an outside folder', () => {
    // git lists the link itself ("? linked", no trailing slash); what lies behind it is not the
    // repository's, so nothing below it gets the "U".
    const linked = buildDecorations(
      toSnapshot(
        parsePorcelainV2(z('# branch.head main', '? linked', '? new dir/', '! cache')),
        '/r',
        '/r',
        '/r',
      ),
      '/r',
    );
    expect(decorationFor(linked, '/r/linked').code).toBe('untracked');
    expect(decorationFor(linked, '/r/linked/a.txt')).toEqual({
      code: null,
      nested: false,
      ignored: false,
    });
    expect(decorationFor(linked, '/r/new dir/a.txt').code).toBe('untracked');
    expect(decorationFor(linked, '/r/cache/x').ignored).toBe(false);
  });

  it('handles thousands of changes quickly', () => {
    const records = ['# branch.head main'];
    for (let i = 0; i < 20_000; i += 1)
      records.push(`1 .M N... 1 1 1 a a pkg${i % 50}/dir${i % 7}/file${i}.ts`);
    const started = performance.now();
    const big = buildDecorations(
      toSnapshot(parsePorcelainV2(z(...records)), '/r', '/r', '/r'),
      '/r',
    );
    expect(performance.now() - started).toBeLessThan(500);
    expect(decorationFor(big, '/r/pkg3').code).toBe('modified');
  });
});
