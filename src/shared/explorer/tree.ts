/**
 * Pure tree logic of the explorer: sorting, visibility (hidden / excluded / git-ignored /
 * filter), flattening of the expanded tree into rows for the virtual list, listing diffs and
 * keyboard helpers. Everything here is unit-tested and independent of React and IPC.
 */
import type { ExplorerEntry } from './types';
import { isSameOrInside, rebase } from './paths';

export type SortMode = 'name' | 'type' | 'modified';

export interface ViewOptions {
  readonly sort: SortMode;
  readonly showHidden: boolean;
  /** Names that are never shown (e.g. ".git", ".DS_Store"). */
  readonly excluded: ReadonlySet<string>;
  /** Git-ignored entries are hidden (otherwise they are shown dimmed). */
  readonly hideIgnored: boolean;
  readonly isIgnored: (path: string) => boolean;
  /** Case-insensitive name filter; empty = none. */
  readonly filter: string;
}

export interface ListingState {
  readonly entries?: readonly ExplorerEntry[];
  readonly loading: boolean;
  readonly error?: string;
  /** Volume of the folder (local hosts). */
  readonly device?: number;
}

export type TreeRow =
  | {
      readonly kind: 'entry';
      readonly entry: ExplorerEntry;
      readonly depth: number;
      readonly expandable: boolean;
      readonly expanded: boolean;
    }
  | {
      readonly kind: 'status';
      /** Folder the status belongs to. */
      readonly parent: string;
      readonly depth: number;
      readonly status: 'loading' | 'error';
      readonly message?: string;
    };

export function isExpandable(entry: ExplorerEntry): boolean {
  return entry.kind === 'directory' && entry.link?.state !== 'cycle';
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function extensionOf(name: string): string {
  const index = name.lastIndexOf('.');
  return index <= 0 ? '' : name.slice(index + 1).toLowerCase();
}

export function compareEntries(a: ExplorerEntry, b: ExplorerEntry, sort: SortMode): number {
  const aDir = a.kind === 'directory';
  const bDir = b.kind === 'directory';
  if (aDir !== bDir) return aDir ? -1 : 1;
  if (sort === 'modified' && a.mtimeMs !== b.mtimeMs) return b.mtimeMs - a.mtimeMs;
  if (sort === 'type' && !aDir) {
    const byExtension = collator.compare(extensionOf(a.name), extensionOf(b.name));
    if (byExtension !== 0) return byExtension;
  }
  return collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
}

export function isVisible(entry: ExplorerEntry, options: ViewOptions): boolean {
  if (options.excluded.has(entry.name)) return false;
  if (!options.showHidden && entry.name.startsWith('.')) return false;
  if (options.hideIgnored && options.isIgnored(entry.path)) return false;
  return true;
}

export function visibleChildren(
  entries: readonly ExplorerEntry[],
  options: ViewOptions,
): ExplorerEntry[] {
  return entries
    .filter((entry) => isVisible(entry, options))
    .sort((a, b) => compareEntries(a, b, options.sort));
}

/**
 * Flattens the visible tree below `root`. With a filter, only matching entries and the folders
 * leading to them are shown, and those folders are opened (only loaded folders are searched).
 */
export function flattenTree(
  root: string,
  listings: ReadonlyMap<string, ListingState>,
  expanded: ReadonlySet<string>,
  options: ViewOptions,
): TreeRow[] {
  const filter = options.filter.trim().toLowerCase();
  const rows: TreeRow[] = [];
  const children = new Map<string, ExplorerEntry[]>();
  const childrenOf = (dir: string): ExplorerEntry[] | null => {
    const cached = children.get(dir);
    if (cached) return cached;
    const entries = listings.get(dir)?.entries;
    if (!entries) return null;
    const visible = visibleChildren(entries, options);
    children.set(dir, visible);
    return visible;
  };
  const matches = new Map<string, boolean>();
  const subtreeMatches = (dir: string, depth: number): boolean => {
    const known = matches.get(dir);
    if (known !== undefined) return known;
    matches.set(dir, false); // guards against cycles through links
    const result =
      depth < 64 &&
      (childrenOf(dir) ?? []).some(
        (entry) =>
          entry.name.toLowerCase().includes(filter) ||
          (isExpandable(entry) && subtreeMatches(entry.path, depth + 1)),
      );
    matches.set(dir, result);
    return result;
  };
  const visit = (dir: string, depth: number): void => {
    const state = listings.get(dir);
    const entries = childrenOf(dir);
    if (!entries) {
      if (filter) return;
      if (state?.error !== undefined)
        rows.push({ kind: 'status', parent: dir, depth, status: 'error', message: state.error });
      else rows.push({ kind: 'status', parent: dir, depth, status: 'loading' });
      return;
    }
    if (state?.error !== undefined && !filter)
      rows.push({ kind: 'status', parent: dir, depth, status: 'error', message: state.error });
    for (const entry of entries) {
      const expandable = isExpandable(entry);
      const nested = filter !== '' && expandable && subtreeMatches(entry.path, depth + 1);
      if (filter && !nested && !entry.name.toLowerCase().includes(filter)) continue;
      const open = expandable && (nested || (!filter && expanded.has(entry.path)));
      rows.push({ kind: 'entry', entry, depth, expandable, expanded: open });
      if (open) visit(entry.path, depth + 1);
    }
  };
  visit(root, 0);
  return rows;
}

function sameEntry(a: ExplorerEntry, b: ExplorerEntry): boolean {
  return (
    a.name === b.name &&
    a.path === b.path &&
    a.kind === b.kind &&
    a.size === b.size &&
    a.mtimeMs === b.mtimeMs &&
    a.link?.target === b.link?.target &&
    a.link?.state === b.link?.state &&
    a.link?.outside === b.link?.outside
  );
}

export interface ListingDiff {
  /** The new entries, reusing unchanged entry objects of the previous listing. */
  readonly entries: readonly ExplorerEntry[];
  readonly added: readonly string[];
  readonly removed: readonly string[];
  /** false when nothing differs (the previous array is returned). */
  readonly changed: boolean;
}

export function diffListing(
  previous: readonly ExplorerEntry[] | undefined,
  next: readonly ExplorerEntry[],
): ListingDiff {
  if (!previous) {
    return { entries: next, added: next.map((e) => e.path), removed: [], changed: true };
  }
  const before = new Map(previous.map((entry) => [entry.path, entry]));
  const added: string[] = [];
  let changed = previous.length !== next.length;
  const entries = next.map((entry) => {
    const old = before.get(entry.path);
    if (!old) {
      added.push(entry.path);
      changed = true;
      return entry;
    }
    if (sameEntry(old, entry)) return old;
    changed = true;
    return entry;
  });
  const now = new Set(next.map((entry) => entry.path));
  const removed = previous.filter((entry) => !now.has(entry.path)).map((entry) => entry.path);
  if (!changed) return { entries: previous, added, removed, changed: false };
  return { entries, added, removed, changed: true };
}

export function rowKey(row: TreeRow): string {
  return row.kind === 'entry' ? row.entry.path : `${row.parent}\0${row.status}`;
}

/** Paths of the entry rows between two paths (inclusive), in display order. */
export function rangeBetween(rows: readonly TreeRow[], from: string, to: string): string[] {
  const paths = rows.flatMap((row) => (row.kind === 'entry' ? [row.entry.path] : []));
  const a = paths.indexOf(from);
  const b = paths.indexOf(to);
  if (a < 0 || b < 0) return b >= 0 ? [to] : [];
  return paths.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/**
 * Type-ahead: the next entry row (starting at `start`, wrapping) whose name starts with
 * `prefix`; a prefix of one repeated character cycles through names starting with it.
 */
export function typeAhead(rows: readonly TreeRow[], start: number, prefix: string): number {
  const needle = prefix.toLowerCase();
  const repeated = needle.length > 1 && [...needle].every((char) => char === needle[0]);
  const target = repeated ? (needle[0] ?? '') : needle;
  const count = rows.length;
  const offset = repeated || needle.length === 1 ? 1 : 0;
  for (let i = 0; i < count; i += 1) {
    const index = (start + offset + i) % count;
    const row = rows[index];
    if (row?.kind === 'entry' && row.entry.name.toLowerCase().startsWith(target)) return index;
  }
  return -1;
}

/** Renames expanded/selected paths after a folder was renamed or moved. */
export function rebasePaths(paths: Iterable<string>, from: string, to: string): string[] {
  return [...paths].map((path) => (isSameOrInside(path, from) ? rebase(path, from, to) : path));
}

/**
 * Volume of `path` as far as the loaded listings tell: its own listing, else (a linked folder)
 * its entry, else the folder it lies in. Undefined when unknown (remote hosts, nothing loaded).
 */
export function deviceOf(
  listings: ReadonlyMap<string, ListingState>,
  path: string,
  parent: string,
): number | undefined {
  const own = listings.get(path)?.device;
  if (own !== undefined) return own;
  const entry = listings.get(parent)?.entries?.find((candidate) => candidate.path === path);
  return entry?.device ?? listings.get(parent)?.device;
}

/**
 * Finder's default for a drag inside the tree: move on the same volume, copy across volumes
 * (⌥ always copies; ⌘ always moves). Unknown volumes count as the same.
 */
export function dragOperation(
  sourceDevices: readonly (number | undefined)[],
  targetDevice: number | undefined,
  modifiers: { readonly altKey: boolean; readonly metaKey: boolean },
): 'move' | 'copy' {
  if (modifiers.altKey) return 'copy';
  if (modifiers.metaKey) return 'move';
  const crosses = sourceDevices.some(
    (device) => device !== undefined && targetDevice !== undefined && device !== targetDevice,
  );
  return crosses ? 'copy' : 'move';
}

/**
 * What a drop from outside the tree (Finder, another workspace's tree) does: a copy, or with ⌘
 * a move (Finder) — but only into a tree with local paths. Into a remote tree it is always an
 * upload, which copies whatever is held: the local originals stay (removing them would rest on
 * a network transfer, and undoing it would need a download).
 */
export function externalDropOperation(
  modifiers: { readonly metaKey: boolean },
  targetHasLocalPaths: boolean,
): 'move' | 'copy' {
  return targetHasLocalPaths && modifiers.metaKey ? 'move' : 'copy';
}
