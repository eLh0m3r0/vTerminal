/**
 * Directory listings for the explorer through a Host's fs: one readdir, the dates the sort order
 * needs, symlinks resolved (target text, type, broken, cycle, outside-the-root).
 */
import { HostError, type DirEntry, type FileStat, type HostFs } from '@shared/host/types';
import { isSymlinkCycle } from '@shared/explorer/names';
import { isSameOrInside, isWorkInProgressName, join } from '@shared/explorer/paths';
import { knownDate } from '@shared/explorer/dates';
import type {
  DirListing,
  EntryKind,
  ExplorerEntry,
  ListingDates,
  SymlinkInfo,
} from '@shared/explorer/types';

export interface Roots {
  /** The workspace root as opened (logical). */
  readonly logical: string;
  /** Its real path (all links resolved). */
  readonly real: string;
}

function kindOf(stat: FileStat): EntryKind {
  return stat.type === 'directory' ? 'directory' : stat.type === 'file' ? 'file' : 'other';
}

async function symlinkEntry(
  fs: HostFs,
  path: string,
  name: string,
  parentReal: string,
  roots: Roots,
): Promise<ExplorerEntry> {
  const target = await fs.readlink(path).catch(() => '');
  try {
    const [stat, real] = await Promise.all([fs.stat(path), fs.realpath(path)]);
    const kind = kindOf(stat);
    const link: SymlinkInfo = {
      target,
      state: kind === 'directory' && isSymlinkCycle(real, parentReal) ? 'cycle' : 'ok',
      outside: !isSameOrInside(real, roots.real),
    };
    return {
      name,
      path,
      kind,
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      link,
      ...(kind === 'directory' && stat.device !== undefined ? { device: stat.device } : {}),
    };
  } catch {
    // Missing target, or a link loop ("a -> a"): shown as a broken, non-expandable link.
    const own = await fs.lstat(path);
    return {
      name,
      path,
      kind: 'file',
      size: own.size,
      mtimeMs: own.mtimeMs,
      link: { target, state: 'broken', outside: false },
    };
  }
}

/**
 * Date Added as the volume keeps it, else (exFAT, most network volumes) when the item itself was
 * created, else modified. Undefined when none of them is known.
 */
async function addedDate(
  fs: HostFs,
  path: string,
  recorded: number | undefined,
): Promise<number | undefined> {
  if (knownDate(recorded)) return recorded;
  const stat = await fs.lstat(path);
  return [stat.birthtimeMs, stat.mtimeMs].find(knownDate);
}

async function entryFor(
  fs: HostFs,
  dir: string,
  dirent: DirEntry,
  parentReal: string,
  roots: Roots,
  dates: ListingDates,
  added: ReadonlyMap<string, number> | null,
): Promise<ExplorerEntry | null> {
  const path = join(dir, dirent.name);
  try {
    const addedMs = added ? await addedDate(fs, path, added.get(dirent.name)) : undefined;
    const date = addedMs === undefined ? {} : { addedMs };
    if (dirent.type === 'symlink')
      return { ...(await symlinkEntry(fs, path, dirent.name, parentReal, roots)), ...date };
    if (dates !== 'modified') {
      const kind: EntryKind =
        dirent.type === 'directory' ? 'directory' : dirent.type === 'file' ? 'file' : 'other';
      return { name: dirent.name, path, kind, size: 0, mtimeMs: 0, ...date };
    }
    const stat = await fs.lstat(path);
    return { name: dirent.name, path, kind: kindOf(stat), size: stat.size, mtimeMs: stat.mtimeMs };
  } catch (error) {
    // Deleted between readdir and stat: simply not listed (the watcher reports it anyway).
    if (error instanceof HostError && error.code === 'not-found') return null;
    throw error;
  }
}

/**
 * `dates`: `modified` adds size and modification time of every entry (one lstat each), `added`
 * when it was added to the folder (one pass over the folder; an lstat only for entries without
 * that date). With `none` only symlinks are stat'ed. A host that has no added dates answers
 * `added` with modification dates; the listing says which ones it carries.
 */
export async function listDirectory(
  fs: HostFs,
  path: string,
  roots: Roots,
  wanted: ListingDates = 'modified',
): Promise<DirListing> {
  const dates = wanted === 'added' && !fs.addedTimes ? 'modified' : wanted;
  const [dirents, parentReal, own, added] = await Promise.all([
    fs.readdir(path),
    fs.realpath(path),
    fs.stat(path),
    dates === 'added' && fs.addedTimes ? fs.addedTimes(path) : null,
  ]);
  const entries = await Promise.all(
    dirents.map((dirent) => entryFor(fs, path, dirent, parentReal, roots, dates, added)),
  );
  return {
    path,
    dates,
    // Work-in-progress siblings of a save or Replace are never shown.
    entries: entries.filter(
      (entry): entry is ExplorerEntry => entry !== null && !isWorkInProgressName(entry.name),
    ),
    ...(own.device !== undefined ? { device: own.device } : {}),
  };
}
