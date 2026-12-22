/**
 * Recursive copy between two file systems ("endpoints"): local → local, local → remote (upload),
 * remote → local (download) and remote → remote all share this engine. Symlinks are copied as
 * links, other special files (sockets, FIFOs, devices) are skipped. The source tree is scanned
 * first so progress has totals; on failure or abort the partially written destination is removed.
 * Replacing an existing destination never removes it before the copy is complete: the copy is
 * written under a temporary sibling name and swapped in (`replaceEntry`).
 *
 * The source may be hostile (a malicious SFTP server choosing names, types and link targets for a
 * download): listed names must be single path components, the tree is bounded in depth and size,
 * every destination stays below `to`, every entry is created exclusively (never through an
 * existing name, so no symlink the copy itself made — e.g. `L` before `l` on a case-insensitive
 * volume — is ever written through), and the folder an entry is created in must still be the one
 * this copy made. Like Finder, copies on one machine keep extended attributes, ACL, flags and
 * dates (`copyMetadata`); entries that arrive from another host are marked (`received`).
 */
import { randomBytes } from 'node:crypto';
import { posix } from 'node:path';
import type { CopyOptions, FileStat, TransferProgress } from '@shared/host/types';
import { HostError } from '@shared/host/types';
import { swapThroughBackup, type SwapLog } from './swapJournal';

export interface FileSink {
  write(chunk: Uint8Array): Promise<void>;
  /** Flushes and closes; the file is complete afterwards. */
  close(): Promise<void>;
  /** Closes without completing (the caller removes the file). */
  abort(): Promise<void>;
}

export interface TreeEndpoint {
  lstat(path: string): Promise<FileStat>;
  /** Entry names of a directory. */
  list(path: string): Promise<string[]>;
  readlink(path: string): Promise<string>;
  /** Creates one directory (parent exists). */
  mkdir(path: string, mode: number): Promise<void>;
  symlink(target: string, path: string): Promise<void>;
  /**
   * Removes a file, link or directory tree the app made or was told to replace — also when its
   * folders are read-only (they are made writable first; links are never followed). A missing
   * path is not an error.
   */
  removeTree(path: string): Promise<void>;
  /** Renames within the endpoint; nothing exists at `to` (callers make sure). */
  rename(from: string, to: string): Promise<void>;
  /**
   * Moves the file or link `from` over the existing file or link `to`: in one atomic step
   * (rename(2), SFTP `posix-rename`) where the endpoint can, otherwise through a backup of `to`
   * that is put back if the move fails — never leaving neither of the two.
   */
  renameOver(from: string, to: string): Promise<void>;
  setMode(path: string, mode: number): Promise<void>;
  /** Sets access and modification time of a file or directory (copies keep the date, like Finder). */
  setTimes(path: string, mtimeMs: number): Promise<void>;
  /** Streams a file's content. */
  read(path: string, signal: AbortSignal | undefined): AsyncIterable<Uint8Array>;
  /** Creates a new file exclusively. */
  create(path: string, mode: number): Promise<FileSink>;
  /** Optional fast path for a whole file on the same endpoint (APFS clone). */
  cloneFile?(from: string, to: string): Promise<void>;
  /** Same endpoint: gives a finished copy the original's metadata (xattrs, ACL, flags, dates). */
  copyMetadata?(from: string, to: string): Promise<void>;
  /** Called for every file and folder written from another endpoint (a download). */
  received?(path: string): Promise<void>;
  /** Journal of swaps through a backup, repaired after a lost connection (swapJournal.ts). */
  readonly swaps?: SwapLog;
}

/** One entry of a copied tree as it was when the copy began (`relative` is '' for the top). */
export interface ScannedEntry {
  readonly relative: string;
  readonly stat: FileStat;
}

const PROGRESS_INTERVAL_MS = 100;
/** Larger files are streamed even when a clone is possible: abortable, with byte progress. */
const CLONE_MAX_BYTES = 8 * 1024 * 1024;
/** Longest file name (bytes) on APFS, HFS+ and the usual Linux file systems. */
const NAME_MAX_BYTES = 255;
/** Bounds of a copied tree (a hostile server can list folders without end). */
export const MAX_TREE_DEPTH = 256;
export const MAX_TREE_ENTRIES = 500_000;

/**
 * Whether `name` can be one entry of a directory listing: non-empty, no "/" or NUL, not "." or
 * "..", at most NAME_MAX bytes. Anything else from a listing means a broken or hostile source.
 */
export function isEntryName(name: string): boolean {
  return (
    name !== '' &&
    name !== '.' &&
    name !== '..' &&
    !name.includes('/') &&
    !name.includes('\0') &&
    Buffer.byteLength(name) <= NAME_MAX_BYTES
  );
}

function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new HostError('aborted', 'aborted');
}

/** True when `inner` is `outer` or lies below it (POSIX paths, no normalisation surprises). */
export function isSameOrInside(inner: string, outer: string): boolean {
  const a = posix.normalize(inner);
  const b = posix.normalize(outer);
  return a === b || a.startsWith(b.endsWith('/') ? b : `${b}/`);
}

function truncateBytes(name: string, maxBytes: number): string {
  if (Buffer.byteLength(name) <= maxBytes) return name;
  let out = '';
  let bytes = 0;
  for (const character of name) {
    const size = Buffer.byteLength(character);
    if (bytes + size > maxBytes) break;
    out += character;
    bytes += size;
  }
  return out;
}

/**
 * A fresh hidden name next to `path` for work in progress (`tmp`: a new entry being written;
 * `old`: an entry moved aside while its replacement is swapped in). Always a valid name, even
 * when the name of `path` is at the length limit.
 */
export function tempSibling(path: string, tag: 'tmp' | 'old' = 'tmp'): string {
  const suffix = `.${randomBytes(4).toString('hex')}.vterm-${tag}`;
  const room = NAME_MAX_BYTES - 1 - Buffer.byteLength(suffix);
  return posix.join(posix.dirname(path), `.${truncateBytes(posix.basename(path), room)}${suffix}`);
}

/** Leftovers of a copy that never finished are removed once they are this old. */
export const STALE_TEMP_MS = 24 * 60 * 60 * 1000;
/** Temporary trees of copies running now: a finished one can carry an old date (its source's). */
const liveTemps = new Set<string>();
/** Exactly what `tempSibling(path, 'tmp')` makes: `.<name>.<8 hex>.vterm-tmp`. */
const TEMP_NAME = /^\..+\.[0-9a-f]{8}\.vterm-tmp$/;

/**
 * Removes hidden `*.vterm-tmp` trees left in `folder` by a copy or download that was cut short
 * (the app quit or crashed, the connection was lost): they are invisible in the explorer and
 * would stay for ever. They are always copies (a moved item never waits under such a name). Only
 * names exactly as `tempSibling` makes them, none a running copy is using, only real files and
 * folders (never links, which are not followed), only when older than `STALE_TEMP_MS`. Best
 * effort: a folder that cannot be listed or an entry that cannot be removed is left alone.
 */
export async function sweepStaleTemps(
  endpoint: TreeEndpoint,
  folder: string,
  now = Date.now(),
): Promise<void> {
  let names: string[];
  try {
    names = await endpoint.list(folder);
  } catch {
    return;
  }
  for (const name of names) {
    if (!TEMP_NAME.test(name)) continue;
    const path = posix.join(folder, name);
    if (liveTemps.has(path)) continue;
    try {
      const stat = await endpoint.lstat(path);
      if (stat.type !== 'directory' && stat.type !== 'file') continue;
      if (now - stat.mtimeMs < STALE_TEMP_MS) continue;
      await endpoint.removeTree(path);
    } catch {
      // Left for another time.
    }
  }
}

async function lstatOrNull(endpoint: TreeEndpoint, path: string): Promise<FileStat | null> {
  try {
    return await endpoint.lstat(path);
  } catch (error) {
    if (error instanceof HostError && error.code === 'not-found') return null;
    throw error;
  }
}

/**
 * Puts the complete entry `incoming` in the place of `target` (both on `endpoint`) and only then
 * removes what was there. Files and links are swapped by `renameOver` (atomic where possible);
 * folders (and type changes) go through a backup sibling that is put back if the swap fails. At
 * no moment is there neither a complete old nor a complete new entry. A backup left over (a
 * visible `.vterm-old` name) is repaired through the endpoint's journal (`swapThroughBackup`).
 */
export async function replaceEntry(
  endpoint: TreeEndpoint,
  incoming: string,
  target: string,
): Promise<void> {
  const [existing, next] = await Promise.all([
    lstatOrNull(endpoint, target),
    endpoint.lstat(incoming),
  ]);
  if (existing === null) {
    await endpoint.rename(incoming, target);
    return;
  }
  if (existing.type !== 'directory' && next.type !== 'directory') {
    await endpoint.renameOver(incoming, target);
    return;
  }
  // A read-only folder cannot be renamed aside: it gets owner access for the swap (it is the
  // item being replaced) and keeps its mode if the swap fails.
  const locked = existing.type === 'directory' && (existing.mode & 0o700) !== 0o700;
  if (locked) await endpoint.setMode(target, existing.mode | 0o700);
  try {
    await swapThroughBackup(
      endpoint,
      { path: incoming, stat: next },
      { path: target, stat: locked ? { ...existing, mode: existing.mode | 0o700 } : existing },
      tempSibling(target, 'old'),
    );
  } catch (error) {
    if (locked) await endpoint.setMode(target, existing.mode).catch(() => undefined);
    throw error;
  }
}

async function scan(
  source: TreeEndpoint,
  root: string,
  signal: AbortSignal | undefined,
): Promise<ScannedEntry[]> {
  const entries: ScannedEntry[] = [];
  const visit = async (relative: string, depth: number): Promise<void> => {
    throwIfAborted(signal);
    if (entries.length >= MAX_TREE_ENTRIES)
      throw new HostError('too-large', `more than ${MAX_TREE_ENTRIES} entries in ${root}`, root);
    const path = relative === '' ? root : `${root === '/' ? '' : root}/${relative}`;
    const stat = await source.lstat(path);
    entries.push({ relative, stat });
    if (stat.type !== 'directory') return;
    if (depth >= MAX_TREE_DEPTH)
      throw new HostError(
        'too-large',
        `folders nested deeper than ${MAX_TREE_DEPTH} in ${root}`,
        root,
      );
    const names = (await source.list(path)).sort();
    const seen = new Set<string>();
    for (const name of names) {
      if (!isEntryName(name) || seen.has(name))
        throw new HostError('invalid-argument', `invalid entry name in ${path}`, path);
      seen.add(name);
    }
    for (const name of names)
      await visit(relative === '' ? name : `${relative}/${name}`, depth + 1);
  };
  await visit('', 0);
  return entries;
}

/**
 * Copies `from` (on `source`) to `to` (on `target`). `to` is the full destination path of the
 * copied entry, not its parent directory. With `overwrite` an existing `to` is replaced only
 * once the copy is complete (see `replaceEntry`); with `clearDestination` the caller clears it
 * then. Resolves with the entries that were copied, as they were when the copy began.
 */
export async function copyTree(
  source: TreeEndpoint,
  from: string,
  target: TreeEndpoint,
  to: string,
  options: CopyOptions = {},
): Promise<readonly ScannedEntry[]> {
  const { overwrite = false, clearDestination, signal, onProgress } = options;
  if (source === target && isSameOrInside(to, from)) {
    throw new HostError('invalid-argument', `cannot copy ${from} into itself`, to);
  }
  throwIfAborted(signal);
  if (!overwrite && !clearDestination && (await lstatOrNull(target, to)) !== null)
    throw new HostError('exists', `${to} already exists`, to);
  await sweepStaleTemps(target, posix.dirname(to));
  // Built under a hidden temporary name and put in place only when complete: a failed or
  // cancelled copy never leaves a partial tree under the real name.
  const temp = tempSibling(to);
  liveTemps.add(temp);
  try {
    const entries = await scan(source, from, signal);
    const finish = await copyEntries(source, from, target, temp, entries, signal, onProgress);
    await placeCopy(target, temp, to, overwrite, clearDestination);
    await finish(to);
    return entries;
  } finally {
    liveTemps.delete(temp);
  }
}

/** Puts the complete copy `temp` in place, or removes it when that fails. */
async function placeCopy(
  target: TreeEndpoint,
  temp: string,
  to: string,
  overwrite: boolean,
  clearDestination: CopyOptions['clearDestination'],
): Promise<void> {
  try {
    await clearDestination?.();
    if ((await lstatOrNull(target, to)) === null) await target.rename(temp, to);
    else if (overwrite) await replaceEntry(target, temp, to);
    else throw new HostError('exists', `${to} already exists`, to);
  } catch (error) {
    await target.removeTree(temp).catch(() => undefined);
    throw error;
  }
}

/**
 * Finishes a move by copy: removes from `source` what `entries` says was copied, unless it
 * changed since. Files edited and entries added meanwhile stay, with the folders they are in.
 * Resolves with whether everything is gone.
 */
export async function removeCopied(
  source: TreeEndpoint,
  from: string,
  entries: readonly ScannedEntry[],
): Promise<boolean> {
  const pathOf = (entry: ScannedEntry): string =>
    entry.relative === '' ? from : posix.join(from, entry.relative);
  // Read-only folders do not let go of their entries; one that stays gets its mode back.
  const locked = entries.filter(
    ({ stat }) => stat.type === 'directory' && (stat.mode & 0o700) !== 0o700,
  );
  for (const entry of locked)
    await source.setMode(pathOf(entry), entry.stat.mode | 0o700).catch(() => undefined);
  let complete = true;
  // Parents come before their children in a scan: backwards, folders are empty when reached.
  for (const entry of [...entries].reverse()) {
    const path = pathOf(entry);
    const now = await lstatOrNull(source, path);
    if (now === null) continue;
    const { stat } = entry;
    const same =
      now.type === stat.type &&
      now.inode === stat.inode &&
      now.device === stat.device &&
      (stat.type === 'directory' || (now.size === stat.size && now.mtimeMs === stat.mtimeMs));
    // Special files are not copied, so they are not removed either.
    if (!same || stat.type === 'other') complete = false;
    else if (stat.type === 'directory' && (await source.list(path)).length > 0) complete = false;
    else await source.removeTree(path);
  }
  if (!complete)
    for (const entry of locked)
      await source.setMode(pathOf(entry), entry.stat.mode).catch(() => undefined);
  return complete;
}

/**
 * Writes a copy of `from` to `to`, which does not exist — a temp name of the caller's, who puts
 * it in place and then calls the returned step with the final path (it applies a top folder's
 * restrictive mode, see `copyEntries`). Removes what it wrote on failure.
 */
export async function buildTree(
  source: TreeEndpoint,
  from: string,
  target: TreeEndpoint,
  to: string,
  options: Pick<CopyOptions, 'signal' | 'onProgress'> = {},
): Promise<(at: string) => Promise<void>> {
  throwIfAborted(options.signal);
  const entries = await scan(source, from, options.signal);
  return copyEntries(source, from, target, to, entries, options.signal, options.onProgress);
}

/**
 * Writes the scanned tree to `to` (which does not exist); removes it again on failure. A folder
 * at the top whose mode would deny its owner access keeps its working mode — it could not be
 * renamed into place otherwise; the returned step applies that mode where it ended up.
 */
async function copyEntries(
  source: TreeEndpoint,
  from: string,
  target: TreeEndpoint,
  to: string,
  entries: readonly ScannedEntry[],
  signal: AbortSignal | undefined,
  onProgress: CopyOptions['onProgress'],
): Promise<(at: string) => Promise<void>> {
  const files = entries.filter((entry) => entry.stat.type === 'file');
  let progress: TransferProgress = {
    bytes: 0,
    totalBytes: files.reduce((sum, entry) => sum + entry.stat.size, 0),
    files: 0,
    totalFiles: files.length,
    current: from,
  };
  let lastReport = 0;
  const report = (force: boolean): void => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastReport < PROGRESS_INTERVAL_MS) return;
    lastReport = now;
    onProgress(progress);
  };

  const local = source === target;
  // Another host decides nothing about setuid/setgid/sticky bits on this one.
  const modeOf = (stat: FileStat): number => (local ? stat.mode : stat.mode & 0o777);
  /** Folders this copy created, with their identity where the endpoint knows it. */
  const made = new Map<string, FileStat>();
  const inside = (path: string): string => {
    const normal = posix.normalize(path);
    if (normal !== to && !normal.startsWith(`${to === '/' ? '' : to}/`))
      throw new HostError('invalid-argument', `${path} is outside ${to}`, path);
    return normal;
  };
  /** The folder an entry goes into must still be the very folder this copy made. */
  const checkParent = async (path: string): Promise<void> => {
    const parent = posix.dirname(path);
    const ours = made.get(parent);
    if (!ours) throw new HostError('invalid-argument', `${parent} was not made by this copy`, path);
    const now = await target.lstat(parent);
    const same =
      now.type === 'directory' &&
      (ours.inode === undefined || (now.inode === ours.inode && now.device === ours.device));
    if (!same) throw new HostError('invalid-argument', `${parent} changed during the copy`, path);
  };

  const directories: { from: string; path: string; stat: FileStat }[] = [];
  try {
    for (const entry of entries) {
      throwIfAborted(signal);
      const sourcePath = entry.relative === '' ? from : posix.join(from, entry.relative);
      const targetPath = entry.relative === '' ? to : inside(`${to}/${entry.relative}`);
      if (entry.relative !== '') await checkParent(targetPath);
      progress = { ...progress, current: sourcePath };
      switch (entry.stat.type) {
        case 'directory':
          // Writable while copying; the original mode is applied once the contents exist.
          await target.mkdir(targetPath, modeOf(entry.stat) | 0o700);
          made.set(targetPath, await target.lstat(targetPath));
          directories.push({ from: sourcePath, path: targetPath, stat: entry.stat });
          break;
        case 'symlink':
          await target.symlink(await source.readlink(sourcePath), targetPath);
          break;
        case 'file':
          await copyFile(
            source,
            sourcePath,
            target,
            targetPath,
            entry.stat,
            modeOf(entry.stat),
            signal,
            (bytes) => {
              progress = { ...progress, bytes: progress.bytes + bytes };
              report(false);
            },
          );
          // The folder may have been swapped while the data flowed: check before touching it.
          if (entry.relative !== '') await checkParent(targetPath);
          // Metadata first: extended attributes need write access the final mode may take away.
          if (local && target.copyMetadata) await target.copyMetadata(sourcePath, targetPath);
          else if (!local && target.received) await target.received(targetPath);
          if ((modeOf(entry.stat) | 0o600) !== modeOf(entry.stat))
            await target.setMode(targetPath, modeOf(entry.stat));
          await target.setTimes(targetPath, entry.stat.mtimeMs);
          progress = { ...progress, files: progress.files + 1 };
          report(false);
          break;
        case 'other':
          break;
      }
    }
    // Deepest first, after their contents exist: writing children changes a folder's date.
    for (const directory of directories.reverse()) {
      if (directory.path !== to) await checkParent(directory.path);
      // Metadata, then the (maybe read-only) mode, then the date (the owner may always set it).
      if (local && target.copyMetadata) await target.copyMetadata(directory.from, directory.path);
      else if (!local && target.received) await target.received(directory.path);
      // The top folder is renamed into place after this: a mode without owner access would
      // forbid that, so such a mode is applied once it is there.
      const deferred = directory.path === to && (modeOf(directory.stat) & 0o700) !== 0o700;
      if (!deferred) await target.setMode(directory.path, modeOf(directory.stat));
      await target.setTimes(directory.path, directory.stat.mtimeMs);
    }
  } catch (error) {
    await target.removeTree(to).catch(() => undefined);
    throw error;
  }
  report(true);
  const root = entries[0]?.stat;
  return async (at) => {
    if (root?.type !== 'directory' || (modeOf(root) & 0o700) === 0o700) return;
    await target.setMode(at, modeOf(root));
  };
}

async function copyFile(
  source: TreeEndpoint,
  from: string,
  target: TreeEndpoint,
  to: string,
  stat: FileStat,
  mode: number,
  signal: AbortSignal | undefined,
  onBytes: (bytes: number) => void,
): Promise<void> {
  if (source === target && source.cloneFile && stat.size <= CLONE_MAX_BYTES) {
    await source.cloneFile(from, to);
    onBytes(stat.size);
    return;
  }
  const sink = await target.create(to, mode | 0o600);
  try {
    for await (const chunk of source.read(from, signal)) {
      throwIfAborted(signal);
      await sink.write(chunk);
      onBytes(chunk.byteLength);
    }
    throwIfAborted(signal);
    await sink.close();
  } catch (error) {
    await sink.abort().catch(() => undefined);
    throw error;
  }
}
