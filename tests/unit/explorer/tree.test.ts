import { describe, expect, it } from 'vitest';
import { dateGroupKey, startOfDay } from '@shared/explorer/dates';
import { capabilitiesFor } from '@shared/host/capabilities';
import type { ExplorerEntry, ListingDates } from '@shared/explorer/types';
import {
  compareEntries,
  deviceOf,
  dragOperation,
  diffListing,
  effectiveSort,
  listingSort,
  externalDropOperation,
  flattenTree,
  rangeBetween,
  rebasePaths,
  rowKey,
  typeAhead,
  type ListingState,
  type TreeRow,
  type ViewOptions,
} from '@shared/explorer/tree';

const NOW = new Date(2026, 11, 22, 14).getTime();
/** Noon `count` calendar days before NOW. */
const daysAgo = (count: number): number => startOfDay(NOW, -count) + 12 * 3_600_000;

const file = (path: string, mtimeMs = 0): ExplorerEntry => ({
  name: path.slice(path.lastIndexOf('/') + 1),
  path,
  kind: 'file',
  size: 1,
  mtimeMs,
});
const dir = (path: string, extra: Partial<ExplorerEntry> = {}): ExplorerEntry => ({
  ...file(path),
  kind: 'directory',
  ...extra,
});

const options = (patch: Partial<ViewOptions> = {}): ViewOptions => ({
  sort: 'name',
  showHidden: true,
  excluded: new Set(['.git']),
  hideIgnored: false,
  isIgnored: () => false,
  filter: '',
  now: NOW,
  ...patch,
});

const listings = (
  entries: Record<string, ExplorerEntry[]>,
  dates: ListingDates = 'none',
): Map<string, ListingState> =>
  new Map(
    Object.entries(entries).map(([path, list]) => [path, { entries: list, loading: false, dates }]),
  );

const names = (rows: readonly TreeRow[]): string[] =>
  rows.map((row) =>
    row.kind === 'entry'
      ? `${'  '.repeat(row.depth)}${row.entry.name}`
      : row.kind === 'group'
        ? `[${dateGroupKey(row.group)}]`
        : `${'  '.repeat(row.depth)}<${row.status}>`,
  );

const TREE = listings({
  '/r': [
    file('/r/b.txt'),
    dir('/r/src'),
    file('/r/.env'),
    dir('/r/.git'),
    file('/r/A.md'),
    file('/r/file10'),
    file('/r/file9'),
  ],
  '/r/src': [file('/r/src/main.ts'), dir('/r/src/lib')],
  '/r/src/lib': [file('/r/src/lib/util.ts')],
});

describe('sorting', () => {
  it('puts folders first and sorts names naturally and case-insensitively', () => {
    expect(names(flattenTree('/r', TREE, new Set(), options()))).toEqual([
      'src',
      '.env',
      'A.md',
      'b.txt',
      'file9',
      'file10',
    ]);
  });

  it('sorts by type and by modification date', () => {
    const entries = [file('/r/z.md', 3), file('/r/a.ts', 1), file('/r/b.md', 2), dir('/r/d')];
    expect([...entries].sort((a, b) => compareEntries(a, b, 'type')).map((e) => e.name)).toEqual([
      'd',
      'b.md',
      'z.md',
      'a.ts',
    ]);
  });

  it('sorts by a date newest first, folders among files, unknown dates last, then by name', () => {
    const added = (path: string, addedMs?: number): ExplorerEntry => ({
      ...file(path, 5),
      ...(addedMs === undefined ? {} : { addedMs }),
    });
    const entries = [
      file('/r/old.md', 1),
      dir('/r/d', { mtimeMs: 2 }),
      file('/r/file10', 2),
      file('/r/file9', 2),
      file('/r/none'),
      file('/r/new.ts', 3),
    ];
    const order = (list: ExplorerEntry[], sort: 'modified' | 'added'): string[] =>
      [...list].sort((a, b) => compareEntries(a, b, sort)).map((e) => e.name);
    expect(order(entries, 'modified')).toEqual([
      'new.ts',
      'd',
      'file9',
      'file10',
      'old.md',
      'none',
    ]);
    expect(
      order([added('/r/x'), added('/r/a', 1), { ...dir('/r/s'), addedMs: 2 }], 'added'),
    ).toEqual(['s', 'a', 'x']);
  });

  it('goes by modification date where the host has no added date (SSH)', () => {
    expect(effectiveSort('added', capabilitiesFor('ssh'))).toBe('modified');
    expect(effectiveSort('added', capabilitiesFor('local'))).toBe('added');
    expect(effectiveSort('added', capabilitiesFor('terminals'))).toBe('added');
    for (const sort of ['name', 'type', 'modified'] as const)
      expect(effectiveSort(sort, capabilitiesFor('ssh'))).toBe(sort);
  });

  it('orders a listing only by dates it carries', () => {
    expect(listingSort('added', 'none')).toBe('name');
    expect(listingSort('added', undefined)).toBe('name');
    expect(listingSort('added', 'modified')).toBe('modified');
    expect(listingSort('modified', 'modified')).toBe('modified');
    expect(listingSort('type', 'added')).toBe('type');
  });
});

describe('flattenTree', () => {
  it('shows expanded folders with depth and hides excluded names', () => {
    expect(names(flattenTree('/r', TREE, new Set(['/r/src', '/r/src/lib']), options()))).toEqual([
      'src',
      '  lib',
      '    util.ts',
      '  main.ts',
      '.env',
      'A.md',
      'b.txt',
      'file9',
      'file10',
    ]);
  });

  it('hides dot-files and git-ignored entries on request', () => {
    const rows = flattenTree(
      '/r',
      TREE,
      new Set(),
      options({ showHidden: false, hideIgnored: true, isIgnored: (path) => path === '/r/b.txt' }),
    );
    expect(names(rows)).toEqual(['src', 'A.md', 'file9', 'file10']);
  });

  it('shows loading and error rows for expanded folders', () => {
    const state = new Map<string, ListingState>([
      ['/r', { entries: [dir('/r/a'), dir('/r/b')], loading: false }],
      ['/r/b', { loading: false, error: 'permission denied' }],
    ]);
    expect(names(flattenTree('/r', state, new Set(['/r/a', '/r/b']), options()))).toEqual([
      'a',
      '  <loading>',
      'b',
      '  <error>',
    ]);
  });

  it('never expands a symlink cycle', () => {
    const state = listings({
      '/r': [dir('/r/loop', { link: { target: '.', state: 'cycle', outside: false } })],
    });
    const rows = flattenTree('/r', state, new Set(['/r/loop']), options());
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ expandable: false, expanded: false });
  });

  it('filters loaded folders, opening the folders that lead to matches', () => {
    const rows = flattenTree('/r', TREE, new Set(), options({ filter: 'UTIL' }));
    expect(names(rows)).toEqual(['src', '  lib', '    util.ts']);
    expect(names(flattenTree('/r', TREE, new Set(), options({ filter: 'nothing' })))).toEqual([]);
  });

  it('renders 10 000 entries quickly', () => {
    const many = Array.from({ length: 10_000 }, (_, i) => file(`/r/file-${i}.txt`));
    const started = performance.now();
    const rows = flattenTree('/r', listings({ '/r': many }), new Set(), options());
    expect(rows).toHaveLength(10_000);
    expect(performance.now() - started).toBeLessThan(100);
  });
});

describe('date groups in the tree', () => {
  const added = (entry: ExplorerEntry, days: number): ExplorerEntry => ({
    ...entry,
    addedMs: daysAgo(days),
  });
  const tree = listings(
    {
      '/r': [
        added(file('/r/a.md'), 3),
        added(dir('/r/src'), 0),
        added(file('/r/b.md'), 0),
        added(dir('/r/.git'), 1),
        added(file('/r/c.md'), 5),
        file('/r/lost'),
        added(file('/r/old'), 800),
      ],
      '/r/src': [added(file('/r/src/z.ts'), 9), added(file('/r/src/new.ts'), 0)],
    },
    'added',
  );
  const byAdded = (patch: Partial<ViewOptions> = {}): TreeRow[] =>
    flattenTree('/r', tree, new Set(['/r/src']), options({ sort: 'added', ...patch }));

  it('stand above the root entries only; opened folders are sorted but not grouped', () => {
    expect(names(byAdded())).toEqual([
      '[today]',
      'b.md',
      'src',
      '  new.ts',
      '  z.ts',
      '[previous7]',
      'a.md',
      'c.md',
      '[year:2024]',
      'old',
      '[none]',
      'lost',
    ]);
    expect(names(byAdded({ sort: 'name' }))[0]).toBe('src');
  });

  it('move on with the day', () => {
    const tomorrow = names(byAdded({ now: startOfDay(NOW, 1) }));
    expect(tomorrow[0]).toBe('[yesterday]');
    expect(tomorrow).not.toContain('[today]');
  });

  it('appear only above what a filter leaves', () => {
    expect(names(byAdded({ filter: 'new' }))).toEqual(['[today]', 'src', '  new.ts']);
    expect(byAdded({ filter: 'nothing' })).toEqual([]);
  });

  it('are absent until the listing carries dates', () => {
    const undated = listings({ '/r': [file('/r/b'), dir('/r/d'), file('/r/a')] });
    const rows = flattenTree('/r', undated, new Set(), options({ sort: 'added' }));
    expect(names(rows)).toEqual(['d', 'a', 'b']);
  });

  it('are skipped by ranges and type-ahead and have keys of their own', () => {
    const rows = byAdded();
    expect(rangeBetween(rows, '/r/src/z.ts', '/r/a.md')).toEqual(['/r/src/z.ts', '/r/a.md']);
    expect(typeAhead(rows, 0, 'to')).toBe(-1);
    expect(typeAhead(rows, 0, 'a')).toBe(6);
    expect(new Set(rows.map(rowKey)).size).toBe(rows.length);
  });
});

describe('diffListing', () => {
  it('reuses unchanged entries and reports additions and removals', () => {
    const a = file('/r/a');
    const b = file('/r/b');
    const next = [a, { ...b, size: 2 }, file('/r/c')];
    const diff = diffListing([a, b, file('/r/gone')], next);
    expect(diff.changed).toBe(true);
    expect(diff.entries[0]).toBe(a);
    expect(diff.entries[1]).not.toBe(b);
    expect(diff.added).toEqual(['/r/c']);
    expect(diff.removed).toEqual(['/r/gone']);
  });

  it('returns the previous array when nothing changed', () => {
    const previous = [file('/r/a'), dir('/r/d')];
    const diff = diffListing(previous, [file('/r/a'), dir('/r/d')]);
    expect(diff.changed).toBe(false);
    expect(diff.entries).toBe(previous);
  });

  it('treats a first listing as all-new', () => {
    expect(diffListing(undefined, [file('/r/a')]).added).toEqual(['/r/a']);
  });
});

describe('keyboard helpers', () => {
  const rows = flattenTree('/r', TREE, new Set(['/r/src']), options());

  it('selects ranges in display order', () => {
    expect(rangeBetween(rows, '/r/A.md', '/r/src/main.ts')).toEqual([
      '/r/src/main.ts',
      '/r/.env',
      '/r/A.md',
    ]);
    expect(rangeBetween(rows, '/r/missing', '/r/A.md')).toEqual(['/r/A.md']);
  });

  it('type-ahead finds prefixes and cycles on a repeated letter', () => {
    const index = (path: string): number =>
      rows.findIndex((row) => row.kind === 'entry' && row.entry.path === path);
    expect(typeAhead(rows, 0, 'fi')).toBe(index('/r/file9'));
    expect(typeAhead(rows, index('/r/file9'), 'f')).toBe(index('/r/file10'));
    expect(typeAhead(rows, index('/r/file10'), 'ff')).toBe(index('/r/file9'));
    expect(typeAhead(rows, 0, 'zzz')).toBe(-1);
  });

  it('rebases paths after a folder rename', () => {
    expect(rebasePaths(['/r/a', '/r/a/b', '/r/ab', '/r/c'], '/r/a', '/r/z')).toEqual([
      '/r/z',
      '/r/z/b',
      '/r/ab',
      '/r/c',
    ]);
  });
});

describe('volumes (Finder drag semantics)', () => {
  const listings = new Map<string, ListingState>([
    [
      '/ws',
      {
        loading: false,
        device: 1,
        entries: [
          { name: 'vol', path: '/ws/vol', kind: 'directory', size: 0, mtimeMs: 0, device: 2 },
          { name: 'a', path: '/ws/a', kind: 'file', size: 0, mtimeMs: 0 },
        ],
      },
    ],
    ['/ws/sub', { loading: false, device: 1, entries: [] }],
  ]);

  it('finds the volume of a folder, a linked folder and a file', () => {
    expect(deviceOf(listings, '/ws/sub', '/ws')).toBe(1);
    expect(deviceOf(listings, '/ws/vol', '/ws')).toBe(2);
    expect(deviceOf(listings, '/ws/a', '/ws')).toBe(1);
    expect(deviceOf(new Map(), '/x/y', '/x')).toBeUndefined();
  });

  it('moves on one volume, copies across volumes, modifiers win', () => {
    const none = { altKey: false, metaKey: false };
    expect(dragOperation([1], 1, none)).toBe('move');
    expect(dragOperation([1], 2, none)).toBe('copy');
    expect(dragOperation([1, 2], 2, none)).toBe('copy');
    expect(dragOperation([1], 2, { altKey: false, metaKey: true })).toBe('move');
    expect(dragOperation([1], 1, { altKey: true, metaKey: false })).toBe('copy');
    expect(dragOperation([undefined], 2, none)).toBe('move');
  });

  it('drops from outside copy (⌘ moves) — into a remote tree they always upload a copy', () => {
    expect(externalDropOperation({ metaKey: false }, true)).toBe('copy');
    expect(externalDropOperation({ metaKey: true }, true)).toBe('move');
    // A4: ⌘ makes no difference for an upload; the local originals stay.
    expect(externalDropOperation({ metaKey: false }, false)).toBe('copy');
    expect(externalDropOperation({ metaKey: true }, false)).toBe('copy');
  });
});
