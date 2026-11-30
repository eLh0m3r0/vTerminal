/**
 * Directory listings for the explorer through a Host's fs: one readdir plus one (l)stat per
 * entry, symlinks resolved (target text, type, broken, cycle, outside-the-root).
 */
import { HostError, type DirEntry, type FileStat, type HostFs } from '@shared/host/types';
import { isSymlinkCycle } from '@shared/explorer/names';
import { isSameOrInside, isWorkInProgressName, join } from '@shared/explorer/paths';
import type { DirListing, EntryKind, ExplorerEntry, SymlinkInfo } from '@shared/explorer/types';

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

async function entryFor(
  fs: HostFs,
  dir: string,
  dirent: DirEntry,
  parentReal: string,
  roots: Roots,
  details: boolean,
): Promise<ExplorerEntry | null> {
  const path = join(dir, dirent.name);
  try {
    if (dirent.type === 'symlink')
      return await symlinkEntry(fs, path, dirent.name, parentReal, roots);
    if (!details) {
      const kind: EntryKind =
        dirent.type === 'directory' ? 'directory' : dirent.type === 'file' ? 'file' : 'other';
      return { name: dirent.name, path, kind, size: 0, mtimeMs: 0 };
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
 * `details` adds size and modification time of every entry (one lstat each); without it only
 * symlinks are stat'ed, which keeps 10 000-entry folders fast.
 */
export async function listDirectory(
  fs: HostFs,
  path: string,
  roots: Roots,
  details = true,
): Promise<DirListing> {
  const [dirents, parentReal, own] = await Promise.all([
    fs.readdir(path),
    fs.realpath(path),
    fs.stat(path),
  ]);
  const entries = await Promise.all(
    dirents.map((dirent) => entryFor(fs, path, dirent, parentReal, roots, details)),
  );
  return {
    path,
    // Work-in-progress siblings of a save or Replace are never shown.
    entries: entries.filter(
      (entry): entry is ExplorerEntry => entry !== null && !isWorkInProgressName(entry.name),
    ),
    ...(own.device !== undefined ? { device: own.device } : {}),
  };
}
