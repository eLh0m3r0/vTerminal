/**
 * Saving a local file like a careful editor (`writeFile` with `atomic`):
 *
 * - symlinks are written through, also dangling ones (their target is created; the link stays);
 * - a file the user may not write is refused (`read-only`) instead of being silently replaced
 *   through its writable folder — also one flagged immutable or append-only (`chflags uchg`,
 *   `schg`, `uappnd`, `sappnd`), whatever its mode says;
 * - normally the new content goes into a temp file next to it, which gets the original's mode,
 *   group, extended attributes (Finder tags, quarantine, …) and owner-settable BSD file flags
 *   (`hidden`, `nodump`, `opaque`; both via vtnative), is flushed and renamed over the original,
 *   so a crash or a full disk never leaves a half-written file;
 * - where replacing would change what the file is — other hard links, another owner, a group or
 *   flags we cannot give the temp file, an access control list, a folder we cannot create files
 *   in or that is immutable or append-only (it would refuse the rename and keep the temp file),
 *   no vtnative — or is not allowed, the file is written in place instead (it keeps its
 *   identity; that write is not atomic, which only matters if it fails half-way: the editor then
 *   still holds the text and reports the failure).
 */
import { constants, type Stats } from 'node:fs';
import {
  access,
  chmod,
  chown,
  lstat,
  open,
  readlink,
  realpath,
  rename,
  rm,
  stat,
  statfs,
} from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { HostError } from '@shared/host/types';
import { tempSibling } from './treeCopy';

const MAX_LINK_HOPS = 40;

// BSD file flags (<sys/stat.h>, chflags(2)).
const UF_NODUMP = 0x1;
const UF_IMMUTABLE = 0x2;
const UF_APPEND = 0x4;
const UF_OPAQUE = 0x8;
const UF_HIDDEN = 0x8000;
const SF_IMMUTABLE = 0x20000;
const SF_APPEND = 0x40000;

/** Content may not be replaced (file) or entries not be renamed or removed (folder). */
const LOCKED_FLAGS = UF_IMMUTABLE | UF_APPEND | SF_IMMUTABLE | SF_APPEND;

/**
 * The flags a replacement carries over: what the owner may set and what describes the file, not
 * its storage. Never carried: UF_IMMUTABLE/UF_APPEND (such a file is refused), UF_COMPRESSED (the
 * new content is not compressed), UF_TRACKED (document IDs — the kernel moves them to a file
 * renamed over a tracked one), UF_DATAVAULT (needs an entitlement), bits without a definition,
 * and every SF_* flag (only root may set them; SF_ARCHIVED rightly goes with the old content).
 */
export const CARRIED_FLAGS = UF_NODUMP | UF_OPAQUE | UF_HIDDEN;

/** What a save takes from vtnative to make a replacement that is the same file. */
export interface FileMetadata {
  /** Gives `to` the extended attributes of `from`; false (nothing copied) when `from` has an ACL. */
  copyXattrs(from: string, to: string): Promise<boolean>;
  /** BSD file flags of a path, links followed. */
  fileFlags(path: string): number;
  /** Sets the BSD file flags of an open file. */
  setFileFlags(fd: number, flags: number): void;
}

/** The flags of `path`, or null when they cannot be read (a save then replaces nothing). */
function flagsOf(metadata: FileMetadata | null, path: string): number | null {
  if (metadata === null) return null;
  try {
    return metadata.fileFlags(path);
  } catch {
    return null;
  }
}

const isLocked = (flags: number | null): boolean => flags !== null && (flags & LOCKED_FLAGS) !== 0;

function errno(error: unknown): string {
  return typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
}

const isPermission = (error: unknown): boolean =>
  ['EACCES', 'EPERM', 'EROFS'].includes(errno(error));

/** The file a save of `path` writes: links followed, also dangling ones (to their target). */
async function saveTarget(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error) {
    if (errno(error) !== 'ENOENT') throw error;
  }
  let current = path;
  for (let hop = 0; hop < MAX_LINK_HOPS; hop += 1) {
    let info: Stats;
    try {
      info = await lstat(current);
    } catch (error) {
      if (errno(error) === 'ENOENT') return current;
      throw error;
    }
    if (!info.isSymbolicLink()) return current;
    current = resolve(dirname(current), await readlink(current));
  }
  throw new HostError('io', `too many levels of symbolic links: ${path}`, path);
}

/**
 * A new file: written under a temp name and renamed into place (never seen half-written). In an
 * immutable or append-only folder, which refuses renames, it is created directly instead.
 */
async function createFile(
  target: string,
  data: Uint8Array,
  mode: number,
  folderFlags: number | null,
): Promise<void> {
  if (isLocked(folderFlags)) {
    const handle = await open(target, 'wx', mode);
    try {
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
    } catch (error) {
      // It was not there before: take the partial file away again where the folder allows it.
      await rm(target, { force: true }).catch(() => undefined);
      throw error;
    }
    return;
  }
  const temp = tempSibling(target);
  try {
    const handle = await open(temp, 'wx', mode);
    try {
      await handle.writeFile(data);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, target);
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/**
 * Overwrites the file itself: content first, then the length, then flushed. A full disk half-way
 * would leave half old, half new, so the volume must have room for all of it first.
 */
async function writeInPlace(target: string, data: Uint8Array): Promise<void> {
  const volume = await statfs(target);
  if (volume.bavail * volume.bsize < data.byteLength)
    throw new HostError('io', `not enough free space to save ${basename(target)}`, target);
  const handle = await open(target, 'r+');
  try {
    await handle.writeFile(data);
    await handle.truncate(data.byteLength);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Gives the open temp file `fd` the carried flags of the original; false when it cannot. */
function carryFlags(metadata: FileMetadata, fd: number, temp: string, original: number): boolean {
  try {
    const current = metadata.fileFlags(temp);
    const wanted = ((current & ~CARRIED_FLAGS) | (original & CARRIED_FLAGS)) >>> 0;
    if (wanted !== current) metadata.setFileFlags(fd, wanted);
    return true;
  } catch {
    return false;
  }
}

/**
 * Writes `data` to a temp file with the original's mode, group, extended attributes and carried
 * flags and renames it over `target`. Resolves false — nothing changed — when that replacement
 * could not be what the file is (an ACL, a group or flags we cannot give it) or not be made or
 * put in place for lack of permission; the caller writes in place then.
 */
async function replaceAtomically(
  target: string,
  existing: Stats,
  flags: number,
  data: Uint8Array,
  metadata: FileMetadata,
): Promise<boolean> {
  const temp = tempSibling(target);
  const mode = existing.mode & 0o7777;
  let handle;
  try {
    // Owner-writable while it is filled; the original mode is applied before the swap.
    handle = await open(temp, 'wx', 0o600);
  } catch (error) {
    if (isPermission(error)) return false;
    throw error;
  }
  try {
    let flagged: boolean;
    try {
      await handle.writeFile(data);
      await handle.sync();
      flagged = carryFlags(metadata, handle.fd, temp, flags);
    } finally {
      await handle.close();
    }
    const copy = await stat(temp);
    // A volume without extended attributes (some SMB/NFS shares) answers with an error: such a
    // file is written in place, which keeps whatever it has.
    const keeps =
      flagged &&
      (await metadata.copyXattrs(target, temp).catch(() => false)) &&
      (copy.gid === existing.gid ||
        (await chown(temp, existing.uid, existing.gid).then(
          () => true,
          () => false,
        )));
    if (!keeps) {
      await rm(temp, { force: true });
      return false;
    }
    await chmod(temp, mode);
    try {
      await rename(temp, target);
    } catch (error) {
      if (!isPermission(error)) throw error;
      await rm(temp, { force: true });
      return false;
    }
    return true;
  } catch (error) {
    await rm(temp, { force: true });
    throw error;
  }
}

/**
 * Saves `data` to `path` as described at the top of this file. `metadata` is vtnative, null when
 * it cannot be loaded: an existing file is then written in place, which keeps all it has.
 */
export async function saveFile(
  path: string,
  data: Uint8Array,
  mode: number,
  metadata: FileMetadata | null,
): Promise<void> {
  const target = await saveTarget(path);
  let existing: Stats | null = null;
  try {
    existing = await stat(target);
  } catch (error) {
    if (errno(error) !== 'ENOENT') throw error;
  }
  const folderFlags = flagsOf(metadata, dirname(target));
  if (existing === null) {
    await createFile(target, data, mode, folderFlags);
    return;
  }
  if (!existing.isFile())
    throw new HostError('invalid-argument', `not a regular file: ${path}`, path);
  const flags = flagsOf(metadata, target);
  if (isLocked(flags)) throw new HostError('read-only', `${basename(path)} is read-only`, path);
  try {
    await access(target, constants.W_OK);
  } catch (error) {
    if (isPermission(error))
      throw new HostError('read-only', `${basename(path)} is read-only`, path);
    throw error;
  }
  const uid = process.getuid?.();
  // Replacing would cut other hard links off or make the file ours: write in place instead.
  if (existing.nlink > 1 || (uid !== undefined && existing.uid !== uid)) {
    await writeInPlace(target, data);
    return;
  }
  // Unknown flags could not be carried over; a locked folder would refuse the swap.
  if (
    metadata === null ||
    flags === null ||
    folderFlags === null ||
    isLocked(folderFlags) ||
    !(await replaceAtomically(target, existing, flags, data, metadata))
  )
    await writeInPlace(target, data);
}
