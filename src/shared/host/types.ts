/**
 * Host abstraction (SPEC §7): everything the app does with a workspace's machine goes through a
 * Host — file system, running commands, starting terminals. `LocalHost` (M1) and `SshHost`
 * (track M2c, over `ssh` + SFTP) implement the same contract, so UI and services never branch on
 * the workspace kind except to hide what `capabilities` says is unsupported.
 *
 * Paths are absolute POSIX paths on the host. Binary content is Uint8Array. Every method rejects
 * with a {@link HostError} whose `code` is one of {@link HOST_ERROR_CODES}.
 */
import type { SessionRun } from '../savedCommands/model';

export type HostKind = 'local' | 'ssh';

export type EntryType = 'file' | 'directory' | 'symlink' | 'other';

export interface FileStat {
  readonly type: EntryType;
  readonly size: number;
  readonly mtimeMs: number;
  /** POSIX permission bits (e.g. 0o644). */
  readonly mode: number;
  /** Volume (st_dev) where the host knows it (local); entries on different volumes differ. */
  readonly device?: number;
  /**
   * Inode (st_ino) where the host knows it (local). With `device` it identifies an entry whatever
   * path names it (symlinked parents, letter case, Unicode normalisation).
   */
  readonly inode?: number;
  /** Creation time where the host knows it (local). */
  readonly birthtimeMs?: number;
}

export interface DirEntry {
  readonly name: string;
  /** Type of the entry itself (a symlink reports `symlink`, not its target's type). */
  readonly type: EntryType;
  /** Symlinks only: type of the (fully resolved) target, or `broken` when it cannot be reached. */
  readonly targetType?: EntryType | 'broken';
  /** lstat-style attributes, present when the host gets them at no extra cost (SFTP). */
  readonly stat?: FileStat;
}

export interface ReadFileOptions {
  /** Reject with `too-large` instead of reading more than this many bytes. */
  readonly maxBytes?: number;
}

export interface WriteFileOptions {
  /**
   * Save like a careful editor: symlinks are written through (a dangling link's target is
   * created), a file the user may not write is refused with `read-only`, and the content goes
   * to a temp file next to the target that replaces it once complete — unless replacing would
   * change what the file is (hard links, owner, group, extended attributes/ACL where the host
   * cannot carry them over, a folder without room for a temp file); then the file is written in
   * place. Hosts document what they can keep (local: everything; SFTP: see `SftpFs.writeFile`).
   */
  readonly atomic?: boolean;
  /** Mode for newly created files (default 0o644 minus umask). */
  readonly mode?: number;
  /** Fail with `exists` if the file already exists. */
  readonly exclusive?: boolean;
}

export interface MkdirOptions {
  /** Create missing parents; an existing directory is not an error. */
  readonly recursive?: boolean;
  /** Mode for the new directory (default 0o755 minus umask). */
  readonly mode?: number;
}

export interface RemoveOptions {
  /** Required to remove a non-empty directory (its contents are removed depth-first). */
  readonly recursive?: boolean;
}

export interface TransferProgress {
  /** Bytes copied so far / in total (total known after the source tree was scanned). */
  readonly bytes: number;
  readonly totalBytes: number;
  readonly files: number;
  readonly totalFiles: number;
  /** Source path being copied right now. */
  readonly current: string;
}

export interface CopyOptions {
  /**
   * When the destination exists: false (default) rejects with `exists`; true replaces it
   * entirely (a directory is never merged). The new entry is completed under a temporary name
   * next to the destination and swapped in; the old one is removed only after that, so a
   * cancel, an error or a lost connection leaves the destination as it was.
   */
  readonly overwrite?: boolean;
  /**
   * Local destinations: called when the new entry is ready to take its place, right before it
   * does, to clear the destination (Replace moves the old item to the Trash). Until it resolves
   * a moved source stays where it was, so no moment has the only copy under a temporary name.
   */
  readonly clearDestination?: () => Promise<void>;
  /** Aborting stops the copy and removes the partially written destination. */
  readonly signal?: AbortSignal;
  /** Called at most a few times per second and once at the end. */
  readonly onProgress?: (progress: TransferProgress) => void;
}

export interface HostFs {
  stat(path: string): Promise<FileStat>;
  lstat(path: string): Promise<FileStat>;
  readdir(path: string): Promise<DirEntry[]>;
  readFile(path: string, options?: ReadFileOptions): Promise<Uint8Array>;
  writeFile(path: string, data: Uint8Array, options?: WriteFileOptions): Promise<void>;
  realpath(path: string): Promise<string>;
  readlink(path: string): Promise<string>;
  /**
   * When each entry of a folder was added to it (Finder's Date Added, ms) by name, read in one
   * pass; only when `capabilities.addedDates`. Entries whose volume keeps no such date are
   * missing (empty when nothing can be told); a symlink has its own date, not its target's.
   */
  addedTimes?(path: string): Promise<ReadonlyMap<string, number>>;
  mkdir(path: string, options?: MkdirOptions): Promise<void>;
  /**
   * Renames/moves within the host. Rejects with `exists` unless `overwrite`, except for a
   * case-only rename of the same entry. With `overwrite` the old entry (file, link or folder) is
   * removed only once the moved one is in its place. A local move to another volume falls back
   * to copy + remove, which is when `signal` and `onProgress` matter.
   */
  rename(from: string, to: string, options?: CopyOptions): Promise<void>;
  /** Permanent delete of a file, symlink (never its target) or directory. */
  remove(path: string, options?: RemoveOptions): Promise<void>;
  /**
   * Moves to the Trash; only when `capabilities.trash` (rejects with `unavailable` otherwise).
   * Resolves with where the item went in the Trash when that is known (for Undo), else null.
   */
  trash(path: string): Promise<string | null>;
  /** Creates a symlink at `path` pointing to `target` (stored verbatim). */
  symlink(target: string, path: string): Promise<void>;
  /** Recursive copy within the host; symlinks are copied as links. */
  copy(from: string, to: string, options?: CopyOptions): Promise<void>;
  /** Copies a local file/folder (e.g. dropped from Finder) to `to` on this host (upload). */
  importLocal(localPath: string, to: string, options?: CopyOptions): Promise<void>;
  /** Copies `from` on this host to the local path `localPath` (download). */
  exportLocal(from: string, localPath: string, options?: CopyOptions): Promise<void>;
}

/** Changed paths reported by a watcher (absolute; files or directories). */
export type WatchListener = (paths: readonly string[]) => void;

export interface HostWatcher {
  close(): void;
}

export interface ExecOptions {
  readonly cwd?: string;
  /** Kill the process after this many ms (default 30 s). */
  readonly timeoutMs?: number;
  /** Cap on captured stdout/stderr each (default 16 MiB); excess fails with `too-large`. */
  readonly maxOutputBytes?: number;
  readonly stdin?: Uint8Array;
  readonly signal?: AbortSignal;
  /** Extra environment variables (names `[A-Za-z_][A-Za-z0-9_]*`), on top of the host's own. */
  readonly env?: Readonly<Record<string, string>>;
  /**
   * Start from {@link ISOLATED_ENV_NAMES} of the host's environment only (plus `env`): nothing
   * else the app or the remote login environment carries reaches the program.
   */
  readonly isolateEnv?: boolean;
  /**
   * Streams stdout: each chunk is handed over as it arrives (the pipe is read only as fast as
   * this returns) and not collected — the result's stdout is empty and `maxOutputBytes` applies
   * to stderr only.
   */
  readonly onStdout?: (chunk: Uint8Array) => void;
}

export interface ExecResult {
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly stdout: Uint8Array;
  readonly stderr: Uint8Array;
}

export interface TerminalRequest {
  readonly sessionId: string;
  readonly cwd: string;
  readonly cols: number;
  readonly rows: number;
  readonly scrollback: number;
  /** Present when recreating a session from its pre-reboot snapshot. */
  readonly restoreBanner?: string;
  /**
   * A saved command run by the user's login shell instead of an interactive shell (never
   * together with `restoreBanner`); the session ends with it.
   */
  readonly run?: SessionRun;
}

/** What a started terminal reports back; mirrors the daemon's SessionInfo essentials. */
export interface SpawnedTerminal {
  readonly sessionId: string;
  readonly pid: number | null;
  readonly file: string;
  readonly cwd: string | null;
}

export interface HostCapabilities {
  /** Move to Trash (local) vs permanent delete (remote). */
  readonly trash: boolean;
  readonly revealInFinder: boolean;
  readonly openWithDefaultApp: boolean;
  /** Recursive FSEvents watching (remote hosts refresh on demand). */
  readonly watch: boolean;
  /**
   * Paths are local file system paths: native drag out to Finder, Quick Look, `open`. Remote
   * hosts go through `exportLocal` (download) instead.
   */
  readonly localPaths: boolean;
  /** Knows when an item was added to its folder (`HostFs.addedTimes`); SFTP has no such date. */
  readonly addedDates: boolean;
}

export interface Host {
  readonly id: string;
  readonly kind: HostKind;
  readonly capabilities: HostCapabilities;
  readonly fs: HostFs;
  /** Runs a program directly (never through a shell). */
  exec(file: string, args: readonly string[], options?: ExecOptions): Promise<ExecResult>;
  /** Starts a terminal session for this host in the session daemon. */
  spawnTerminal(request: TerminalRequest): Promise<SpawnedTerminal>;
  /**
   * Recursive change notifications for a directory tree; only when `capabilities.watch` (throws
   * `unavailable` otherwise). `onError` reports a watcher that stopped (e.g. the root was deleted).
   * Services never call this directly: they share one watcher per root (`fs/rootWatchers.ts`).
   */
  watch(root: string, listener: WatchListener, onError: (error: HostError) => void): HostWatcher;
}

/** What an `isolateEnv` exec keeps of the environment (plus every `LC_*`). */
export const ISOLATED_ENV_NAMES: readonly string[] = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'TMPDIR',
  'LANG',
  'TZ',
  // Only locate the user's own global git config (trusted, like HOME/.gitconfig); the
  // repository-controlled and per-command variables (GIT_DIR, GIT_CONFIG_PARAMETERS, …) stay out.
  'XDG_CONFIG_HOME',
  'GIT_CONFIG_GLOBAL',
];

export function isIsolatedEnvName(name: string): boolean {
  return ISOLATED_ENV_NAMES.includes(name) || /^LC_[A-Z_]+$/.test(name);
}

export const HOST_ERROR_CODES = [
  'not-found',
  'exists',
  'not-a-directory',
  'is-a-directory',
  'not-empty',
  'permission-denied',
  /** Saving refused: the file exists and the user may not write it. */
  'read-only',
  'too-large',
  'timeout',
  'aborted',
  'unavailable',
  'invalid-argument',
  /** A move to another volume is complete, but its source changed meanwhile: that part was kept. */
  'source-changed',
  'io',
] as const;
export type HostErrorCode = (typeof HOST_ERROR_CODES)[number];

export class HostError extends Error {
  override name = 'HostError';
  constructor(
    readonly code: HostErrorCode,
    message: string,
    readonly path?: string,
  ) {
    super(message);
  }
}
