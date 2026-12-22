import { spawn } from 'node:child_process';
import { constants, createReadStream, watch, type FSWatcher, type Stats } from 'node:fs';
import {
  access,
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  unlink,
  utimes,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type {
  CopyOptions,
  DirEntry,
  EntryType,
  ExecOptions,
  ExecResult,
  FileStat,
  Host,
  HostCapabilities,
  HostErrorCode,
  HostFs,
  HostWatcher,
  MkdirOptions,
  ReadFileOptions,
  RemoveOptions,
  SpawnedTerminal,
  TerminalRequest,
  WatchListener,
  WriteFileOptions,
} from '@shared/host/types';
import { LOCAL_CAPABILITIES } from '@shared/host/capabilities';
import { HostError, isIsolatedEnvName } from '@shared/host/types';
import type { CreateArgs, SessionInfo } from '@shared/protocol/messages';
import {
  buildTerminalEnv,
  isStrippedVariable,
  type TerminalEnvOptions,
} from '@shared/terminal/env';
import { shellLaunch } from '@shared/terminal/shell';
import { addedTimes, copyMetadata, exclusiveRename, quarantine } from './fileMetadata';
import { saveFile, type FileMetadata } from './localSave';
import {
  copyTree,
  removeCopied,
  replaceEntry,
  type FileSink,
  type ScannedEntry,
  type TreeEndpoint,
} from './treeCopy';

/** Starts sessions in the daemon; implemented by the session service. */
export interface TerminalLauncher {
  create(args: CreateArgs): Promise<SessionInfo>;
}

export interface LocalTerminalConfig {
  /** Shell executable; empty = login shell. */
  readonly shell: string;
  readonly shellIntegration: boolean;
}

export interface LocalHostOptions {
  readonly launcher: TerminalLauncher;
  readonly terminalConfig: () => LocalTerminalConfig;
  readonly integrationDir: string;
  readonly loginShell: string;
  readonly baseEnv: () => NodeJS.ProcessEnv;
  readonly envOptions: TerminalEnvOptions;
  /**
   * Moves a path to the Trash and tells where it went (null when the mechanism cannot say,
   * e.g. Electron's `shell.trashItem`); absent = trash unavailable.
   */
  readonly trashItem?: (path: string) => Promise<string | null>;
  /**
   * vtnative's file metadata functions (extended attributes, BSD file flags) that let a save
   * replace a file without losing what it is; null or absent = files are saved in place.
   */
  readonly fileMetadata?: () => FileMetadata | null;
}

const ERRNO_CODES: Readonly<Record<string, HostErrorCode>> = {
  ENOENT: 'not-found',
  EEXIST: 'exists',
  ENOTDIR: 'not-a-directory',
  EISDIR: 'is-a-directory',
  ENOTEMPTY: 'not-empty',
  ABORT_ERR: 'aborted',
  EACCES: 'permission-denied',
  EPERM: 'permission-denied',
  EROFS: 'permission-denied',
  EINVAL: 'invalid-argument',
  ENAMETOOLONG: 'invalid-argument',
  ELOOP: 'io',
};

/** Any error as a HostError (errno codes mapped, AbortError → `aborted`, the rest `io`). */
export function toHostError(error: unknown, path?: string): HostError {
  if (error instanceof HostError) return error;
  const errno =
    typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : '';
  const aborted = error instanceof Error && error.name === 'AbortError';
  const message = error instanceof Error ? error.message : String(error);
  return new HostError(aborted ? 'aborted' : (ERRNO_CODES[errno] ?? 'io'), message, path);
}

function entryType(stats: Stats): EntryType {
  if (stats.isSymbolicLink()) return 'symlink';
  if (stats.isDirectory()) return 'directory';
  if (stats.isFile()) return 'file';
  return 'other';
}

function toFileStat(stats: Stats): FileStat {
  return {
    type: entryType(stats),
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    mode: stats.mode & 0o7777,
    device: stats.dev,
    inode: stats.ino,
    birthtimeMs: stats.birthtimeMs,
  };
}

async function guard<T>(path: string, action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    throw toHostError(error, path);
  }
}

function requireAbsolute(path: string): void {
  if (!path.startsWith('/') || path.includes('\0')) {
    throw new HostError('invalid-argument', `not an absolute path: ${path}`, path);
  }
}

const DEFAULT_MAX_READ = 512 * 1024 * 1024;

/** Makes `path` and the folders below it writable for their owner (links are not followed). */
async function makeWritable(path: string): Promise<void> {
  const info = await lstat(path).catch(() => null);
  if (!info?.isDirectory()) return;
  if ((info.mode & 0o700) !== 0o700) await chmod(path, (info.mode & 0o7777) | 0o700);
  for (const name of await readdir(path)) await makeWritable(join(path, name));
}

/** `rm -rf`, also for a tree whose folders are read-only (a half-finished copy of one). */
async function removeForcefully(path: string): Promise<void> {
  try {
    await rm(path, { recursive: true, force: true });
  } catch (error) {
    if (toHostError(error).code !== 'permission-denied') throw error;
    await makeWritable(path);
    await rm(path, { recursive: true, force: true });
  }
}

/**
 * rename(2) that never replaces what appeared at `to` meanwhile — not even an empty folder. With
 * the native addon that is one atomic renamex_np(RENAME_EXCL). Without it (or on a volume that
 * lacks it, ENOTSUP) a file is linked (which fails if `to` exists) and its temp name removed; a
 * folder cannot replace a non-empty one, and a last check covers the rest.
 */
async function renameExclusive(from: string, to: string): Promise<void> {
  const exclusive = exclusiveRename();
  if (exclusive) {
    try {
      await renameAny(from, to, (a, b) => {
        exclusive(a, b);
        return Promise.resolve();
      });
      return;
    } catch (error) {
      if (!isErrno(error, 'ENOTSUP')) throw error;
    }
  }
  const info = await lstat(from);
  if (info.isFile()) {
    const linked = await link(from, to).then(
      () => true,
      (error: unknown) => {
        if (toHostError(error).code === 'exists') throw error;
        return false;
      },
    );
    if (linked) {
      await unlink(from);
      return;
    }
  }
  if ((await lstat(to).catch(() => null)) !== null)
    throw new HostError('exists', `${to} already exists`, to);
  await renameAny(from, to);
}

/**
 * rename(2), also for a read-only folder (review round 3, N2): macOS refuses to rename a folder
 * its owner may not write. It gets owner write for the rename and its mode back afterwards.
 */
async function renameAny(
  from: string,
  to: string,
  move: (from: string, to: string) => Promise<void> = rename,
): Promise<void> {
  try {
    await move(from, to);
  } catch (error) {
    if (!isErrno(error, 'EACCES') && !isErrno(error, 'EPERM')) throw error;
    const info = await lstat(from).catch(() => null);
    if (!info?.isDirectory() || (info.mode & 0o200) !== 0) throw error;
    const mode = info.mode & 0o7777;
    await chmod(from, mode | 0o200);
    try {
      await move(from, to);
    } catch (retry) {
      await chmod(from, mode).catch(() => undefined);
      throw retry;
    }
    await chmod(to, mode);
  }
}

/** The local file system as a copy endpoint (see treeCopy.ts). */
export const localEndpoint: TreeEndpoint = {
  lstat: async (path) => guard(path, async () => toFileStat(await lstat(path))),
  list: async (path) => guard(path, () => readdir(path)),
  readlink: async (path) => guard(path, () => readlink(path)),
  mkdir: async (path, mode) => {
    await guard(path, () => mkdir(path, { mode }));
  },
  symlink: async (target, path) => {
    await guard(path, () => symlink(target, path));
  },
  removeTree: async (path) => {
    await guard(path, () => removeForcefully(path));
  },
  rename: async (from, to) => {
    await guard(from, () => renameExclusive(from, to));
  },
  renameOver: async (from, to) => {
    await guard(from, () => renameAny(from, to));
  },
  setMode: async (path, mode) => {
    await guard(path, () => chmod(path, mode));
  },
  setTimes: async (path, mtimeMs) => {
    const time = mtimeMs / 1000;
    await guard(path, () => utimes(path, time, time));
  },
  read: (path, signal) => {
    const stream = createReadStream(path, { highWaterMark: 256 * 1024, signal });
    return {
      async *[Symbol.asyncIterator]() {
        try {
          for await (const chunk of stream) yield chunk as Buffer;
        } catch (error) {
          throw toHostError(error, path);
        }
      },
    };
  },
  create: async (path, mode) => {
    const handle = await guard(path, () => open(path, 'wx', mode));
    const sink: FileSink = {
      write: async (chunk) => {
        // writeFile, not write: a nearly full disk takes only a part, which is not an error.
        await guard(path, () => handle.writeFile(chunk));
      },
      close: async () => {
        await guard(path, () => handle.close());
      },
      abort: () => handle.close(),
    };
    return sink;
  },
  copyMetadata: (from, to) => copyMetadata(from, to),
  received: (path) => quarantine(path),
  cloneFile: async (from, to) => {
    await guard(from, () =>
      copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE),
    );
  },
};

async function localCopy(
  from: string,
  to: string,
  options: CopyOptions,
): Promise<readonly ScannedEntry[]> {
  requireAbsolute(from);
  requireAbsolute(to);
  // Lexical checks cannot see links: a folder must not be copied into itself via a symlinked path.
  const [realFrom, realParent] = await Promise.all([
    realpath(from).catch(() => from),
    realpath(dirname(to)).catch(() => dirname(to)),
  ]);
  if (realParent === realFrom || realParent.startsWith(`${realFrom}/`)) {
    throw new HostError('invalid-argument', `cannot copy ${from} into itself`, to);
  }
  return copyTree(localEndpoint, from, localEndpoint, to, options);
}

/** A move to another volume: the source goes only once its copy is complete and in place. */
async function moveByCopy(from: string, to: string, options: CopyOptions): Promise<void> {
  const copied = await localCopy(from, to, options);
  if (!(await removeCopied(localEndpoint, from, copied)))
    throw new HostError('source-changed', `${from} changed while it was moved; kept`, from);
}

class LocalFs implements HostFs {
  constructor(
    private readonly trashItem: ((path: string) => Promise<string | null>) | undefined,
    private readonly fileMetadata: (() => FileMetadata | null) | undefined,
  ) {}

  async stat(path: string): Promise<FileStat> {
    requireAbsolute(path);
    return guard(path, async () => toFileStat(await stat(path)));
  }

  async lstat(path: string): Promise<FileStat> {
    requireAbsolute(path);
    return guard(path, async () => toFileStat(await lstat(path)));
  }

  async readdir(path: string): Promise<DirEntry[]> {
    requireAbsolute(path);
    return guard(path, async () => {
      const entries = await readdir(path, { withFileTypes: true });
      return Promise.all(
        entries.map(async (entry): Promise<DirEntry> => {
          if (!entry.isSymbolicLink()) {
            const type = entry.isDirectory() ? 'directory' : entry.isFile() ? 'file' : 'other';
            return { name: entry.name, type };
          }
          let targetType: EntryType | 'broken';
          try {
            targetType = entryType(await stat(join(path, entry.name)));
          } catch {
            targetType = 'broken';
          }
          return { name: entry.name, type: 'symlink', targetType };
        }),
      );
    });
  }

  async addedTimes(path: string): Promise<ReadonlyMap<string, number>> {
    requireAbsolute(path);
    return guard(path, () => addedTimes(path));
  }

  async readFile(path: string, options: ReadFileOptions = {}): Promise<Uint8Array> {
    requireAbsolute(path);
    const maxBytes = options.maxBytes ?? DEFAULT_MAX_READ;
    return guard(path, async () => {
      const handle = await open(path, 'r');
      try {
        const info = await handle.stat();
        if (info.isDirectory())
          throw new HostError('is-a-directory', `is a directory: ${path}`, path);
        if (info.size > maxBytes)
          throw new HostError('too-large', `file exceeds ${maxBytes} bytes`, path);
        // Read up to maxBytes + 1 so files that grew after stat are still caught.
        const buffer = Buffer.alloc(Math.min(info.size, maxBytes) + 1);
        let offset = 0;
        for (;;) {
          const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
          if (bytesRead === 0) break;
          offset += bytesRead;
          if (offset >= buffer.length) break;
        }
        if (offset > maxBytes)
          throw new HostError('too-large', `file exceeds ${maxBytes} bytes`, path);
        return new Uint8Array(buffer.buffer, buffer.byteOffset, offset);
      } finally {
        await handle.close();
      }
    });
  }

  async writeFile(path: string, data: Uint8Array, options: WriteFileOptions = {}): Promise<void> {
    requireAbsolute(path);
    const { atomic = true, mode = 0o644, exclusive = false } = options;
    await guard(path, async () => {
      if (exclusive || !atomic) {
        const handle = await open(path, exclusive ? 'wx' : 'w', mode);
        try {
          await handle.writeFile(data);
        } finally {
          await handle.close();
        }
        return;
      }
      await saveFile(path, data, mode, this.fileMetadata?.() ?? null);
    });
  }

  async realpath(path: string): Promise<string> {
    requireAbsolute(path);
    return guard(path, () => realpath(path));
  }

  async readlink(path: string): Promise<string> {
    requireAbsolute(path);
    return guard(path, () => readlink(path));
  }

  async mkdir(path: string, options: MkdirOptions = {}): Promise<void> {
    requireAbsolute(path);
    await guard(path, () =>
      mkdir(path, { recursive: options.recursive ?? false, mode: options.mode ?? 0o755 }),
    );
  }

  async rename(from: string, to: string, options: CopyOptions = {}): Promise<void> {
    requireAbsolute(from);
    requireAbsolute(to);
    await guard(from, async () => {
      const [source, existing] = await Promise.all([lstat(from), lstat(to).catch(() => null)]);
      // A case-only rename on a case-insensitive volume reports the source itself.
      const sameEntry =
        existing !== null && existing.ino === source.ino && existing.dev === source.dev;
      const { clearDestination, ...rest } = options;
      if (existing && !sameEntry && clearDestination) {
        if ((await stat(dirname(to))).dev !== source.dev) {
          await moveByCopy(from, to, options);
          return;
        }
        await clearDestination();
        await renameExclusive(from, to);
        return;
      }
      if (existing && !sameEntry) {
        if (!options.overwrite) throw new HostError('exists', `${to} already exists`, to);
        if ((await stat(dirname(to))).dev === source.dev) {
          await replaceEntry(localEndpoint, from, to);
          return;
        }
        // Another volume: the copy replaces `to` once complete, then the source goes.
        await moveByCopy(from, to, { ...rest, overwrite: true });
        return;
      }
      try {
        await renameAny(from, to);
      } catch (error) {
        if (isErrno(error, 'EXDEV')) {
          await moveByCopy(from, to, rest);
          return;
        }
        throw error;
      }
    });
  }

  async remove(path: string, options: RemoveOptions = {}): Promise<void> {
    requireAbsolute(path);
    await guard(path, async () => {
      const info = await lstat(path);
      if (!info.isDirectory()) await unlink(path);
      else if (options.recursive) await rm(path, { recursive: true });
      else await rmdir(path);
    });
  }

  async trash(path: string): Promise<string | null> {
    requireAbsolute(path);
    if (!this.trashItem) throw new HostError('unavailable', 'the Trash is not available', path);
    const trashItem = this.trashItem;
    return guard(path, async () => {
      await lstat(path);
      return trashItem(path);
    });
  }

  async symlink(target: string, path: string): Promise<void> {
    requireAbsolute(path);
    if (target === '' || target.includes('\0'))
      throw new HostError('invalid-argument', 'invalid link target', path);
    await guard(path, () => symlink(target, path));
  }

  async copy(from: string, to: string, options: CopyOptions = {}): Promise<void> {
    await localCopy(from, to, options);
  }

  async importLocal(localPath: string, to: string, options: CopyOptions = {}): Promise<void> {
    await localCopy(localPath, to, options);
  }

  async exportLocal(from: string, localPath: string, options: CopyOptions = {}): Promise<void> {
    await localCopy(from, localPath, options);
  }
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === code;
}

/** Environment for non-terminal helper processes (git, rg): the app's env minus internals. */
export function helperEnv(base: NodeJS.ProcessEnv): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(base)) {
    if (value !== undefined && !isStrippedVariable(name)) env[name] = value;
  }
  return env;
}

export class LocalHost implements Host {
  readonly id = 'local';
  readonly kind = 'local' as const;
  readonly capabilities: HostCapabilities = LOCAL_CAPABILITIES;
  readonly fs: HostFs;

  constructor(private readonly options: LocalHostOptions) {
    this.fs = new LocalFs(options.trashItem, options.fileMetadata);
  }

  exec(file: string, args: readonly string[], options: ExecOptions = {}): Promise<ExecResult> {
    const {
      cwd,
      timeoutMs = 30_000,
      maxOutputBytes = 16 * 1024 * 1024,
      stdin,
      signal,
      env: extraEnv,
      isolateEnv,
      onStdout,
    } = options;
    return new Promise((resolvePromise, reject) => {
      if (signal?.aborted) {
        reject(new HostError('aborted', 'aborted'));
        return;
      }
      const child = spawn(file, [...args], {
        cwd,
        env: {
          ...(isolateEnv
            ? Object.fromEntries(
                Object.entries(helperEnv(this.options.baseEnv())).filter(([name]) =>
                  isIsolatedEnvName(name),
                ),
              )
            : helperEnv(this.options.baseEnv())),
          ...extraEnv,
        },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const stdout: Buffer[] = [];
      const stderr: Buffer[] = [];
      let outBytes = 0;
      let errBytes = 0;
      let failure: HostError | null = null;
      const fail = (error: HostError): void => {
        failure ??= error;
        child.kill('SIGKILL');
      };
      const timer = setTimeout(() => {
        fail(new HostError('timeout', `${file} timed out after ${timeoutMs} ms`));
      }, timeoutMs);
      const onAbort = (): void => {
        fail(new HostError('aborted', 'aborted'));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (chunk: Buffer) => {
        if (onStdout) {
          if (failure === null)
            onStdout(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.length));
          return;
        }
        outBytes += chunk.length;
        if (outBytes > maxOutputBytes)
          fail(new HostError('too-large', `${file} output exceeds ${maxOutputBytes} bytes`));
        else stdout.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        errBytes += chunk.length;
        if (errBytes > maxOutputBytes)
          fail(new HostError('too-large', `${file} output exceeds ${maxOutputBytes} bytes`));
        else stderr.push(chunk);
      });
      child.stdin.on('error', () => {
        // The program may exit without reading stdin (EPIPE); its exit status tells the story.
      });
      child.stdin.end(stdin ? Buffer.from(stdin) : undefined);
      child.on('error', (error) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        reject(toHostError(error, file));
      });
      child.on('close', (exitCode, exitSignal) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (failure) {
          reject(failure);
          return;
        }
        resolvePromise({
          exitCode,
          signal: exitSignal,
          stdout: new Uint8Array(Buffer.concat(stdout)),
          stderr: new Uint8Array(Buffer.concat(stderr)),
        });
      });
    });
  }

  async spawnTerminal(request: TerminalRequest): Promise<SpawnedTerminal> {
    const config = this.options.terminalConfig();
    const env = buildTerminalEnv(this.options.baseEnv(), this.options.envOptions);
    const shell = config.shell !== '' ? config.shell : this.options.loginShell;
    try {
      await access(shell, constants.X_OK);
    } catch (error) {
      throw toHostError(error, shell);
    }
    const launch = shellLaunch({
      shell,
      integrationDir: config.shellIntegration ? this.options.integrationDir : null,
      env,
      ...(request.run !== undefined ? { command: request.run.command } : {}),
    });
    // A saved command runs in the folder the user chose or not at all (never somewhere else).
    const cwd =
      request.run !== undefined
        ? await this.existingDirectory(request.cwd)
        : await this.usableDirectory(request.cwd, env.HOME ?? '/');
    const info = await this.options.launcher.create({
      id: request.sessionId,
      spec: {
        file: launch.file,
        args: [...launch.args],
        cwd,
        env: { ...env, ...launch.env },
        cols: request.cols,
        rows: request.rows,
      },
      scrollback: request.scrollback,
      ...(request.restoreBanner !== undefined
        ? { restore: { banner: request.restoreBanner } }
        : {}),
    });
    return { sessionId: info.id, pid: info.pid, file: info.file, cwd: info.cwd };
  }

  /** Recursive FSEvents watcher (Node's recursive `fs.watch` uses FSEvents on macOS). */
  watch(root: string, listener: WatchListener, onError: (error: HostError) => void): HostWatcher {
    requireAbsolute(root);
    let watcher: FSWatcher;
    try {
      watcher = watch(root, { recursive: true, persistent: false }, (_event, filename) => {
        listener([filename ? join(root, filename) : root]);
      });
    } catch (error) {
      throw toHostError(error, root);
    }
    watcher.on('error', (error) => {
      onError(toHostError(error, root));
    });
    return {
      close: () => {
        watcher.close();
      },
    };
  }

  /** The requested directory if it still exists, else the fallback (e.g. a deleted project dir). */
  private async existingDirectory(path: string): Promise<string> {
    let isDirectory: boolean;
    try {
      isDirectory = (await stat(path)).isDirectory();
    } catch (error) {
      throw toHostError(error, path);
    }
    if (!isDirectory) throw new HostError('not-a-directory', 'not a folder', path);
    return path;
  }

  private async usableDirectory(path: string, fallback: string): Promise<string> {
    try {
      if ((await stat(path)).isDirectory()) return path;
    } catch {
      // Fall through to the fallback directory.
    }
    return fallback;
  }
}
