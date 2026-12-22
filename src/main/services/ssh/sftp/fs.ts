/**
 * `HostFs` over SFTP. Reads and writes are pipelined (several requests in flight, sized by the
 * server's `limits@openssh.com`), saves are atomic where the server allows it (temp file +
 * `posix-rename@openssh.com`, mode preserved, symlinks written through) with a safe fallback,
 * and SFTP v3's generic FAILURE status is refined into precise error codes where it matters.
 */
import { posix } from 'node:path';
import type {
  CopyOptions,
  DirEntry,
  EntryType,
  FileStat,
  HostFs,
  MkdirOptions,
  ReadFileOptions,
  RemoveOptions,
  WriteFileOptions,
} from '@shared/host/types';
import { HostError } from '@shared/host/types';
import { isWorkInProgressName } from '@shared/explorer/paths';
import { localEndpoint } from '../../hosts/localHost';
import { swapThroughBackup, type HostSwaps, type RepairFs } from '../../hosts/swapJournal';
import {
  buildTree,
  copyTree,
  isSameOrInside,
  replaceEntry,
  tempSibling,
  type FileSink,
  type TreeEndpoint,
} from '../../hosts/treeCopy';
import type { SftpClient } from './client';
import {
  OPEN_FLAGS,
  S_IFDIR,
  S_IFLNK,
  S_IFMT,
  S_IFREG,
  type SftpAttrs,
  type NameEntry,
} from './codec';

/** Requests in flight per transfer; with 256 KiB chunks that is 8 MiB at most. */
const WINDOW = 32;
/** A file may grow this much past its size while it is read; more is a server without end. */
export const READ_GROWTH_BYTES = 16 * 1024 * 1024;
/** Average bytes a READ has to deliver: short reads forever would never finish. */
const MIN_BYTES_PER_READ = 512;
const DEFAULT_CHUNK = 32 * 1024;
const MAX_CHUNK = 256 * 1024;
const DEFAULT_MAX_READ = 512 * 1024 * 1024;
/** How far a save looks into a folder listing for the file's hard link count. */
const LINK_SCAN_ENTRIES = 5000;

export function attrsType(attrs: SftpAttrs, longname?: string): EntryType {
  if (attrs.permissions !== undefined) {
    const format = attrs.permissions & S_IFMT;
    if (format === S_IFDIR) return 'directory';
    if (format === S_IFREG) return 'file';
    if (format === S_IFLNK) return 'symlink';
    return 'other';
  }
  // Servers without permissions in attrs: the `ls -l` style long name tells the type.
  const kind = longname?.charAt(0);
  return kind === 'd' ? 'directory' : kind === 'l' ? 'symlink' : kind === '-' ? 'file' : 'other';
}

export function toFileStat(attrs: SftpAttrs, longname?: string): FileStat {
  return {
    type: attrsType(attrs, longname),
    size: attrs.size ?? 0,
    mtimeMs: (attrs.mtime ?? 0) * 1000,
    mode: (attrs.permissions ?? 0) & 0o7777,
  };
}

function requireAbsolute(path: string): void {
  if (!path.startsWith('/') || path.includes('\0'))
    throw new HostError('invalid-argument', `not an absolute path: ${path}`, path);
}

const isCode = (error: unknown, code: string): boolean =>
  error instanceof HostError && error.code === code;

export interface SftpFsOptions {
  /** The current client (reconnecting when the previous one died). */
  readonly client: () => Promise<SftpClient>;
  /** This host's journal of swaps through a backup (repaired through the next connection). */
  readonly swaps?: HostSwaps;
}

export class SftpFs implements HostFs {
  private chunkSize: Promise<number> | null = null;
  private chunkClient: SftpClient | null = null;
  /** Temp entries (`tempSibling`) being written now, with the kind of entry they are. */
  private readonly temps = new Map<string, EntryType>();
  /**
   * Temp entries this file system meant to remove (partial copies, temp files) when the
   * connection was gone, with their kind. Removed through the next connection before anything
   * else uses it — after the host's journaled swaps are repaired.
   */
  private readonly leftovers = new Map<string, EntryType>();
  private cleanedWith: SftpClient | null = null;
  private cleaning: Promise<void> | null = null;

  constructor(private readonly options: SftpFsOptions) {
    if (options.swaps) this.endpoint = { ...this.endpoint, swaps: options.swaps };
  }

  private async sftp(): Promise<SftpClient> {
    const client = await this.options.client();
    const work = this.leftovers.size > 0 || this.options.swaps?.pending() === true;
    if (work && this.cleanedWith !== client) {
      this.cleanedWith = client;
      this.cleaning = this.cleanUp(client).finally(() => {
        this.cleaning = null;
      });
    }
    if (this.cleaning) await this.cleaning;
    return client;
  }

  private async cleanUp(client: SftpClient): Promise<void> {
    await this.options.swaps?.repair(this.repairFs(client));
    await this.removeLeftovers(client);
  }

  /** The repair's view of this host, straight through `client` (no cleanup re-entry). */
  private repairFs(client: SftpClient): RepairFs {
    return {
      lstat: (path) =>
        client.lstat(path).then(
          (attrs) => toFileStat(attrs),
          (error: unknown) => {
            if (isCode(error, 'not-found')) return null;
            throw error;
          },
        ),
      rename: (from, to) => client.rename(from, to),
      removeTree: (path) => this.removeWith(client, path),
      list: async (dir) => (await client.list(dir)).map((entry) => entry.filename),
    };
  }

  /**
   * Removes the leftover temp entries — each only while it is still the kind of entry the app
   * created under that (random, exclusively created) name; anything else is kept and reported.
   * Entries a journaled swap names are the repair's to decide about.
   */
  private async removeLeftovers(client: SftpClient): Promise<void> {
    for (const [path, type] of [...this.leftovers]) {
      if (this.options.swaps?.owns(path) === true) continue;
      try {
        const now = await client.lstat(path);
        if (attrsType(now) !== type || !isWorkInProgressName(posix.basename(path))) {
          this.leftovers.delete(path);
          this.options.swaps?.report({ result: 'keptLeftover', target: path });
          continue;
        }
        await this.removeWith(client, path);
        this.leftovers.delete(path);
      } catch (error) {
        if (isCode(error, 'not-found')) this.leftovers.delete(path);
        else if (isCode(error, 'unavailable')) return;
      }
    }
  }

  /**
   * Removes a file, link or tree with `client` (no refinement; used for cleanup): read-only
   * folders are made writable first, so a half-finished copy of a read-only tree can go too.
   */
  private async removeWith(client: SftpClient, path: string): Promise<void> {
    const info = await client.lstat(path);
    if (attrsType(info) !== 'directory') {
      await client.remove(path);
      return;
    }
    const mode = (info.permissions ?? 0o700) & 0o7777;
    if ((mode & 0o700) !== 0o700) await client.setstat(path, { permissions: mode | 0o700 });
    for (const entry of await client.list(path))
      await this.removeWith(client, posix.join(path, entry.filename));
    await client.rmdir(path);
  }

  /**
   * Removes something unfinished; if the connection is gone, a temp entry of ours is removed
   * through the next one (anything else stays for the swap repair, or for the user).
   */
  private async discard(path: string): Promise<void> {
    try {
      // A half-finished copy of a read-only tree has read-only folders: those are opened up.
      await this.remove(path, { recursive: true }).catch(async (error: unknown) => {
        if (!isCode(error, 'permission-denied')) throw error;
        await this.removeWith(await this.sftp(), path);
      });
    } catch (error) {
      if (isCode(error, 'unavailable')) {
        const type = this.temps.get(path);
        if (type !== undefined) this.leftovers.set(path, type);
      } else if (!isCode(error, 'not-found')) throw error;
    }
  }

  /** Runs `work` while `temp` is known as a temp entry of kind `type` (see `discard`). */
  private async withTemp<T>(temp: string, type: EntryType, work: () => Promise<T>): Promise<T> {
    this.temps.set(temp, type);
    try {
      return await work();
    } finally {
      this.temps.delete(temp);
    }
  }

  /** Transfer chunk size for a client (cached per client). */
  private async chunk(client: SftpClient): Promise<number> {
    if (this.chunkClient !== client || !this.chunkSize) {
      this.chunkClient = client;
      this.chunkSize = client
        .limits()
        .then((limits) =>
          limits
            ? Math.max(4096, Math.min(MAX_CHUNK, limits.maxRead, limits.maxWrite))
            : DEFAULT_CHUNK,
        )
        .catch(() => DEFAULT_CHUNK);
    }
    return this.chunkSize;
  }

  /** Refines a generic SFTP failure by looking at what is at `path`. */
  private async refine(
    error: unknown,
    path: string,
    expect: 'absent' | 'directory' | 'empty-dir',
  ): Promise<never> {
    // v3 has no ENOTDIR/EEXIST/ENOTEMPTY: OpenSSH reports them as FAILURE or NO_SUCH_FILE.
    if (!(error instanceof HostError) || (error.code !== 'io' && error.code !== 'not-found'))
      throw error;
    const client = await this.sftp();
    const existing = await (expect === 'directory' ? client.stat(path) : client.lstat(path)).catch(
      () => null,
    );
    if (expect === 'absent' && existing)
      throw new HostError('exists', `${path} already exists`, path);
    if (expect === 'directory' && existing && attrsType(existing) !== 'directory')
      throw new HostError('not-a-directory', `not a directory: ${path}`, path);
    if (expect === 'empty-dir' && existing && attrsType(existing) === 'directory')
      throw new HostError('not-empty', `directory not empty: ${path}`, path);
    throw error;
  }

  async stat(path: string): Promise<FileStat> {
    requireAbsolute(path);
    return toFileStat(await (await this.sftp()).stat(path));
  }

  async lstat(path: string): Promise<FileStat> {
    requireAbsolute(path);
    return toFileStat(await (await this.sftp()).lstat(path));
  }

  async readdir(path: string): Promise<DirEntry[]> {
    requireAbsolute(path);
    const client = await this.sftp();
    let entries: NameEntry[];
    try {
      entries = await client.list(path);
    } catch (error) {
      return this.refine(error, path, 'directory');
    }
    return Promise.all(
      entries.map(async (entry): Promise<DirEntry> => {
        const stat = toFileStat(entry.attrs, entry.longname);
        if (stat.type !== 'symlink') return { name: entry.filename, type: stat.type, stat };
        let targetType: EntryType | 'broken';
        try {
          targetType = attrsType(await client.stat(posix.join(path, entry.filename)));
        } catch {
          targetType = 'broken';
        }
        return { name: entry.filename, type: 'symlink', targetType, stat };
      }),
    );
  }

  /** Streams a remote file in order with pipelined reads. */
  async *readStream(path: string, signal?: AbortSignal): AsyncGenerator<Uint8Array> {
    const client = await this.sftp();
    const chunk = await this.chunk(client);
    const handle = await client.open(
      path,
      OPEN_FLAGS.READ,
      {},
      { path, ...(signal ? { signal } : {}) },
    );
    interface Read {
      readonly offset: number;
      readonly length: number;
      readonly result: Promise<Uint8Array | null>;
    }
    const queue: Read[] = [];
    const issue = (offset: number, length: number): Read => {
      const result = client.read(handle, offset, length, { path, ...(signal ? { signal } : {}) });
      result.catch(() => undefined); // awaited in order below; avoid unhandled rejections
      return { offset, length, result };
    };
    let next = 0;
    let eof = false;
    let received = 0;
    let requests = 0;
    const track = (read: Read): Read => {
      requests += 1;
      return read;
    };
    try {
      const info = await client.fstat(handle, { path });
      if (attrsType(info) === 'directory')
        throw new HostError('is-a-directory', `is a directory: ${path}`, path);
      // The server is not trusted to ever say EOF: what it may send is bounded by the size it
      // reported (plus growth while reading), and so is the number of reads.
      const limit = (info.size ?? 0) + READ_GROWTH_BYTES;
      const maxRequests = Math.ceil(limit / MIN_BYTES_PER_READ) + WINDOW;
      for (;;) {
        while (!eof && queue.length < WINDOW && next < limit) {
          queue.push(track(issue(next, chunk)));
          next += chunk;
        }
        const head = queue.shift();
        if (!head) {
          if (!eof)
            throw new HostError('io', `the server sent more than the size of ${path}`, path);
          break;
        }
        const data = await head.result;
        if (data === null) {
          eof = true;
          continue;
        }
        received += data.byteLength;
        if (received > limit || requests > maxRequests)
          throw new HostError('io', `the server sent more than the size of ${path}`, path);
        if (data.byteLength < head.length) {
          // Short read: fetch the rest of this range before anything after it.
          queue.unshift(track(issue(head.offset + data.byteLength, head.length - data.byteLength)));
        }
        if (data.byteLength > 0) yield data;
      }
    } finally {
      for (const pending of queue) await pending.result.catch(() => undefined);
      await client.closeHandle(handle, { path }).catch(() => undefined);
    }
  }

  async readFile(path: string, options: ReadFileOptions = {}): Promise<Uint8Array> {
    requireAbsolute(path);
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_READ;
    const info = await this.stat(path);
    if (info.type === 'directory')
      throw new HostError('is-a-directory', `is a directory: ${path}`, path);
    if (info.size > maxBytes)
      throw new HostError('too-large', `file exceeds ${maxBytes} bytes`, path);
    const chunks: Uint8Array[] = [];
    let total = 0;
    for await (const data of this.readStream(path)) {
      total += data.byteLength;
      if (total > maxBytes)
        throw new HostError('too-large', `file exceeds ${maxBytes} bytes`, path);
      chunks.push(data);
    }
    const out = new Uint8Array(total);
    let offset = 0;
    for (const data of chunks) {
      out.set(data, offset);
      offset += data.byteLength;
    }
    return out;
  }

  /**
   * Opens a remote file for pipelined writing (`mode` for a file that is created). `truncate`:
   * closing cuts the file to what was written (writing an existing file in place).
   */
  async createSink(path: string, flags: number, mode: number, truncate = false): Promise<FileSink> {
    const client = await this.sftp();
    const chunk = await this.chunk(client);
    let handle: Uint8Array;
    try {
      const attrs = flags & OPEN_FLAGS.CREAT ? { permissions: mode } : {};
      handle = await client.open(path, OPEN_FLAGS.WRITE | flags, attrs, { path });
    } catch (error) {
      if (flags & OPEN_FLAGS.EXCL) return this.refine(error, path, 'absent');
      throw error;
    }
    const inflight: Promise<void>[] = [];
    let offset = 0;
    let failure: HostError | null = null;
    const track = (promise: Promise<void>): void => {
      const tracked = promise.catch((error: unknown) => {
        failure ??= error instanceof HostError ? error : new HostError('io', String(error), path);
      });
      inflight.push(tracked);
    };
    const drainTo = async (limit: number): Promise<void> => {
      while (inflight.length > limit) await inflight.shift();
      if (failure !== null) throw failure;
    };
    return {
      write: async (data) => {
        for (let start = 0; start < data.byteLength; start += chunk) {
          const piece = data.subarray(start, Math.min(start + chunk, data.byteLength));
          track(client.write(handle, offset, piece, { path }));
          offset += piece.byteLength;
          await drainTo(WINDOW);
        }
      },
      close: async () => {
        await drainTo(0);
        if (truncate) await client.fsetstat(handle, { size: offset }, { path });
        await client.fsync(handle, { path }).catch(() => undefined);
        await client.closeHandle(handle, { path });
      },
      abort: async () => {
        await drainTo(0).catch(() => undefined);
        await client.closeHandle(handle, { path }).catch(() => undefined);
      },
    };
  }

  private async writeAll(
    path: string,
    data: Uint8Array,
    flags: number,
    mode: number,
    truncate = false,
  ): Promise<void> {
    const sink = await this.createSink(path, flags, mode, truncate);
    try {
      await sink.write(data);
      await sink.close();
    } catch (error) {
      await sink.abort();
      throw error;
    }
  }

  /**
   * Saves like the local host as far as SFTP v3 allows: links are written through (a dangling
   * link's target is created — REALPATH resolves it), a file we may not write is refused
   * (`read-only`), and the content goes to a temp file with the file's mode (and owner/group
   * where the server lets us set them) that replaces it with `posix-rename` (else through a
   * backup, never leaving neither). It is written in place instead when a replacement would
   * not be the same file: other hard links (the link count comes from the folder listing, so it
   * is only seen within its first LINK_SCAN_ENTRIES entries), an owner/group the temp file
   * cannot get, a folder without room for a temp file. Unlike locally, extended attributes and
   * ACLs are invisible to SFTP v3 and do not survive a replace.
   */
  async writeFile(path: string, data: Uint8Array, options: WriteFileOptions = {}): Promise<void> {
    requireAbsolute(path);
    const { atomic = true, mode = 0o644, exclusive = false } = options;
    if (exclusive) {
      await this.writeAll(path, data, OPEN_FLAGS.CREAT | OPEN_FLAGS.EXCL, mode);
      return;
    }
    if (!atomic) {
      await this.writeAll(path, data, OPEN_FLAGS.CREAT | OPEN_FLAGS.TRUNC, mode);
      return;
    }
    const client = await this.sftp();
    let target = path;
    const own = await client.lstat(path).catch((error: unknown) => {
      if (isCode(error, 'not-found')) return null;
      throw error;
    });
    if (own && attrsType(own) === 'symlink') target = await client.realpath(path);
    const existing =
      own && attrsType(own) !== 'symlink'
        ? own
        : await client.stat(target).catch((error: unknown) => {
            if (isCode(error, 'not-found')) return null;
            throw error;
          });
    if (existing === null) {
      await this.createFile(client, target, data, mode);
      return;
    }
    if (attrsType(existing) !== 'file')
      throw new HostError('invalid-argument', `not a regular file: ${path}`, path);
    await this.requireWritable(client, target, path);
    if (
      (await this.linkCount(client, target)) > 1 ||
      !(await this.replaceAtomically(client, target, existing, data))
    )
      await this.writeAll(target, data, 0, 0, true);
  }

  /** A new file: written under a temp name, then renamed into place. */
  private async createFile(
    client: SftpClient,
    target: string,
    data: Uint8Array,
    mode: number,
  ): Promise<void> {
    const temp = tempSibling(target);
    await this.withTemp(temp, 'file', async () => {
      try {
        await this.writeAll(temp, data, OPEN_FLAGS.CREAT | OPEN_FLAGS.EXCL, mode);
        await client.rename(temp, target);
      } catch (error) {
        await this.discard(temp).catch(() => undefined);
        throw error;
      }
    });
  }

  /** Refuses a file this user may not write (opening it for writing is the only way to ask). */
  private async requireWritable(client: SftpClient, target: string, path: string): Promise<void> {
    let handle: Uint8Array;
    try {
      handle = await client.open(target, OPEN_FLAGS.WRITE, {}, { path: target });
    } catch (error) {
      if (isCode(error, 'permission-denied'))
        throw new HostError('read-only', `${posix.basename(path)} is read-only`, path);
      throw error;
    }
    await client.closeHandle(handle, { path: target }).catch(() => undefined);
  }

  /** The file's hard link count from its folder's `ls -l` style listing (1 when not seen). */
  private async linkCount(client: SftpClient, target: string): Promise<number> {
    const folder = posix.dirname(target);
    const name = posix.basename(target);
    let handle: Uint8Array;
    try {
      handle = await client.opendir(folder, { path: folder });
    } catch {
      return 1;
    }
    try {
      for (let seen = 0; seen < LINK_SCAN_ENTRIES;) {
        const batch = await client.readdir(handle, { path: folder });
        if (batch === null) break;
        const entry = batch.find((candidate) => candidate.filename === name);
        if (entry) return Number(/^\S+\s+(\d+)\s/.exec(entry.longname)?.[1] ?? 1);
        seen += batch.length;
      }
      return 1;
    } catch {
      return 1;
    } finally {
      await client.closeHandle(handle, { path: folder }).catch(() => undefined);
    }
  }

  /**
   * Writes `data` to a temp file that gets the original's mode, owner and group, then swaps it
   * in. Resolves false — nothing changed — when the temp file cannot be created or given the
   * owner/group, or not be swapped in for lack of permission (the caller writes in place).
   */
  private async replaceAtomically(
    client: SftpClient,
    target: string,
    existing: SftpAttrs,
    data: Uint8Array,
  ): Promise<boolean> {
    const temp = tempSibling(target);
    return this.withTemp(temp, 'file', () =>
      this.replaceThrough(client, temp, target, existing, data),
    );
  }

  private async replaceThrough(
    client: SftpClient,
    temp: string,
    target: string,
    existing: SftpAttrs,
    data: Uint8Array,
  ): Promise<boolean> {
    try {
      await this.writeAll(temp, data, OPEN_FLAGS.CREAT | OPEN_FLAGS.EXCL, 0o600);
    } catch (error) {
      await this.discard(temp).catch(() => undefined);
      if (isCode(error, 'permission-denied')) return false;
      throw error;
    }
    try {
      const made = await client.lstat(temp);
      const { uid, gid } = existing;
      if (uid !== undefined && gid !== undefined && (made.uid !== uid || made.gid !== gid)) {
        const owned = await client.setstat(temp, { uid, gid }).then(
          () => true,
          () => false,
        );
        if (!owned) {
          await this.discard(temp);
          return false;
        }
      }
      if (existing.permissions !== undefined)
        await client.setstat(temp, { permissions: existing.permissions & 0o7777 });
      try {
        await this.replaceFile(client, temp, target);
      } catch (error) {
        if (!isCode(error, 'permission-denied')) throw error;
        // A folder that refuses the swap can refuse removing the temp file too (append-only:
        // `chflags uappnd`, `chattr +a`); SFTP cannot tell beforehand. Save in place anyway.
        await this.discard(temp).catch((discardError: unknown) => {
          if (!isCode(discardError, 'permission-denied')) throw discardError;
        });
        return false;
      }
      return true;
    } catch (error) {
      await this.discard(temp).catch(() => undefined);
      throw error;
    }
  }

  /**
   * Moves the file `from` over the existing file `to`: atomically with `posix-rename`, else
   * (SFTP v3 rename never replaces) `to` steps aside as a backup that is put back if the move
   * fails, so there is always a complete copy of one of both (journaled: `swapThroughBackup`).
   */
  private async replaceFile(client: SftpClient, from: string, to: string): Promise<void> {
    if (client.extensions.has('posix-rename@openssh.com')) {
      await client.posixRename(from, to);
      return;
    }
    const [incoming, existing] = await Promise.all([client.lstat(from), client.lstat(to)]);
    await swapThroughBackup(
      this.endpoint,
      { path: from, stat: toFileStat(incoming) },
      { path: to, stat: toFileStat(existing) },
      tempSibling(to, 'old'),
    );
  }

  async realpath(path: string): Promise<string> {
    requireAbsolute(path);
    const client = await this.sftp();
    // OpenSSH's REALPATH canonicalises even missing paths; the contract wants not-found.
    await client.stat(path);
    return client.realpath(path);
  }

  async readlink(path: string): Promise<string> {
    requireAbsolute(path);
    return (await this.sftp()).readlink(path);
  }

  async mkdir(path: string, options: MkdirOptions = {}): Promise<void> {
    requireAbsolute(path);
    const client = await this.sftp();
    const mode = options.mode ?? 0o755;
    if (options.recursive) {
      const existing = await client.stat(path).catch(() => null);
      if (existing) {
        if (attrsType(existing) !== 'directory')
          throw new HostError('exists', `${path} exists and is not a directory`, path);
        return;
      }
      const parent = posix.dirname(path);
      if (parent !== path) await this.mkdir(parent, { recursive: true, mode });
    }
    try {
      await client.mkdir(path, { permissions: mode });
    } catch (error) {
      if (options.recursive && isCode(error, 'io')) {
        const now = await client.stat(path).catch(() => null);
        if (now && attrsType(now) === 'directory') return; // created concurrently
      }
      await this.refine(error, path, 'absent');
    }
  }

  async rename(from: string, to: string, options: CopyOptions = {}): Promise<void> {
    requireAbsolute(from);
    requireAbsolute(to);
    const client = await this.sftp();
    await client.lstat(from);
    const existing = await client.lstat(to).catch(() => null);
    if (existing && (await this.isCaseOnlyRename(client, from, to))) {
      await client.rename(from, to);
      return;
    }
    if (existing) {
      if (!options.overwrite) throw new HostError('exists', `${to} already exists`, to);
      await replaceEntry(this.endpoint, from, to);
      return;
    }
    await client.rename(from, to);
  }

  /**
   * `to` differs from `from` only in letter case and names the same entry (the server's file
   * system is case-insensitive, e.g. a Mac): the folder lists `from` but not `to` verbatim.
   */
  private async isCaseOnlyRename(client: SftpClient, from: string, to: string): Promise<boolean> {
    if (from === to || from.toLowerCase() !== to.toLowerCase()) return false;
    if (posix.dirname(from) !== posix.dirname(to)) return false;
    const names = new Set((await client.list(posix.dirname(from))).map((entry) => entry.filename));
    return names.has(posix.basename(from)) && !names.has(posix.basename(to));
  }

  async remove(path: string, options: RemoveOptions = {}): Promise<void> {
    requireAbsolute(path);
    const client = await this.sftp();
    const info = await client.lstat(path);
    if (attrsType(info) !== 'directory') {
      await client.remove(path);
      return;
    }
    if (options.recursive) {
      for (const entry of await client.list(path))
        await this.removeWith(client, posix.join(path, entry.filename));
    }
    try {
      await client.rmdir(path);
    } catch (error) {
      await this.refine(error, path, 'empty-dir');
    }
  }

  trash(path: string): Promise<string | null> {
    return Promise.reject(new HostError('unavailable', 'remote hosts have no Trash', path));
  }

  async symlink(target: string, path: string): Promise<void> {
    requireAbsolute(path);
    if (target === '' || target.includes('\0'))
      throw new HostError('invalid-argument', 'invalid link target', path);
    const client = await this.sftp();
    try {
      await client.symlink(target, path);
    } catch (error) {
      await this.refine(error, path, 'absent');
    }
  }

  /** This file system as a copy endpoint. */
  readonly endpoint: TreeEndpoint = {
    lstat: (path) => this.lstat(path),
    list: async (path) => (await (await this.sftp()).list(path)).map((entry) => entry.filename),
    readlink: (path) => this.readlink(path),
    mkdir: async (path, mode) => {
      await this.mkdir(path, { mode });
    },
    symlink: (target, path) => this.symlink(target, path),
    removeTree: (path) => this.discard(path),
    rename: async (from, to) => {
      await (await this.sftp()).rename(from, to);
    },
    renameOver: async (from, to) => {
      await this.replaceFile(await this.sftp(), from, to);
    },
    setMode: async (path, mode) => {
      await (await this.sftp()).setstat(path, { permissions: mode });
    },
    setTimes: async (path, mtimeMs) => {
      const time = Math.floor(mtimeMs / 1000);
      await (await this.sftp()).setstat(path, { atime: time, mtime: time });
    },
    read: (path, signal) => this.readStream(path, signal),
    create: (path, mode) => this.createSink(path, OPEN_FLAGS.CREAT | OPEN_FLAGS.EXCL, mode),
  };

  /**
   * Copies onto this host always under a temp name (`tempSibling`, created exclusively), which
   * is renamed into place once complete (SFTP rename never replaces) or, with `overwrite`,
   * swapped in for an existing `to` (`replaceEntry`). A lost connection therefore only ever
   * leaves a temp entry of the app's own (its kind known), never a partial item under a real
   * name that something else might take meanwhile.
   */
  private async copyIn(
    source: TreeEndpoint,
    from: string,
    to: string,
    options: CopyOptions,
  ): Promise<void> {
    const { overwrite = false, ...rest } = options;
    if (source === this.endpoint && isSameOrInside(to, from))
      throw new HostError('invalid-argument', `cannot copy ${from} into itself`, to);
    const existing = await this.lstat(to).catch((error: unknown) => {
      if (isCode(error, 'not-found')) return null;
      throw error;
    });
    if (existing && !overwrite) throw new HostError('exists', `${to} already exists`, to);
    const { type } = await source.lstat(from);
    const temp = tempSibling(to);
    await this.withTemp(temp, type, async () => {
      const finish = await buildTree(source, from, this.endpoint, temp, rest);
      try {
        if (existing) await replaceEntry(this.endpoint, temp, to);
        else await this.endpoint.rename(temp, to);
      } catch (error) {
        await this.discard(temp);
        throw error;
      }
      await finish(to);
    });
  }

  copy(from: string, to: string, options: CopyOptions = {}): Promise<void> {
    requireAbsolute(from);
    requireAbsolute(to);
    return this.copyIn(this.endpoint, from, to, options);
  }

  importLocal(localPath: string, to: string, options: CopyOptions = {}): Promise<void> {
    requireAbsolute(localPath);
    requireAbsolute(to);
    return this.copyIn(localEndpoint, localPath, to, options);
  }

  async exportLocal(from: string, localPath: string, options: CopyOptions = {}): Promise<void> {
    requireAbsolute(from);
    requireAbsolute(localPath);
    await copyTree(this.endpoint, from, localEndpoint, localPath, options);
  }
}
