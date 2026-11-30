/**
 * Which entry a path names, for the transfer engine's "same item", "into itself" and "contains
 * the source" rules. Paths are no proof: a symlinked parent, a case-insensitive volume or another
 * Unicode normalisation (APFS treats NFC and NFD spellings as one name) make different strings
 * name one entry. Local hosts compare device + inode; hosts that only know paths (SFTP v3 has no
 * inode) compare canonical paths and settle spellings that differ only in case or normalisation
 * by looking at the folder listing.
 */
import type { FileStat, HostFs } from '@shared/host/types';
import { basename, dirname, join } from '@shared/explorer/paths';

export interface EntryId {
  /** Canonical path (parent folders resolved; the entry itself as named). */
  readonly real: string;
  readonly device?: number;
  readonly inode?: number;
}

function withStat(real: string, stat: FileStat): EntryId {
  return {
    real,
    ...(stat.device !== undefined ? { device: stat.device } : {}),
    ...(stat.inode !== undefined ? { inode: stat.inode } : {}),
  };
}

const fold = (path: string): string => path.normalize('NFC').toLowerCase();

/** Identities on one file system; folder lookups are cached (one job, folders stay put). */
export class Identities {
  private readonly folders = new Map<string, Promise<EntryId>>();

  constructor(private readonly fs: HostFs) {}

  /** The folder `path` leads to (links followed). */
  folder(path: string): Promise<EntryId> {
    let cached = this.folders.get(path);
    if (!cached) {
      cached = this.fs
        .realpath(path)
        .then(async (real) => withStat(real, await this.fs.lstat(real)));
      this.folders.set(path, cached);
    }
    return cached;
  }

  /** The entry at `path` itself (`stat` = its lstat): a symlink is the link, not its target. */
  async entry(path: string, stat: FileStat): Promise<EntryId> {
    const parent = await this.folder(dirname(path));
    return withStat(join(parent.real, basename(path)), stat);
  }

  async same(a: EntryId, b: EntryId): Promise<boolean> {
    if (a.inode !== undefined && b.inode !== undefined)
      return a.device === b.device && a.inode === b.inode;
    if (a.real === b.real) return true;
    if (fold(a.real) !== fold(b.real)) return false;
    return this.sameByListing(a.real, b.real);
  }

  /** Whether the folder `inner` is `outer` or lies (at any depth) below it. */
  async within(inner: EntryId, outer: EntryId): Promise<boolean> {
    let current = inner;
    for (;;) {
      if (await this.same(current, outer)) return true;
      if (current.real === '/') return false;
      const parent = dirname(current.real);
      current =
        outer.inode !== undefined
          ? withStat(parent, await this.fs.lstat(parent))
          : { real: parent };
    }
  }

  /**
   * Canonical paths equal up to case/normalisation name one entry unless a folder on the way
   * lists both spellings verbatim (then the file system tells them apart). An unreadable
   * listing answers "same", which only ever makes the engine more careful.
   */
  private async sameByListing(a: string, b: string): Promise<boolean> {
    const left = a.split('/');
    const right = b.split('/');
    if (left.length !== right.length) return false;
    for (let index = 1; index < left.length; index += 1) {
      const one = left[index] as string;
      const other = right[index] as string;
      if (one === other) continue;
      let names: Set<string>;
      try {
        const parent = left.slice(0, index).join('/') || '/';
        names = new Set((await this.fs.readdir(parent)).map((entry) => entry.name));
      } catch {
        return true;
      }
      if (names.has(one) && names.has(other)) return false;
    }
    return true;
  }
}
