/**
 * The recently modified log files of one folder. The whole tree is walked at first and every few
 * minutes; in between only the paths the watcher reported are looked at again: a running agent
 * appends to one file every second, next to thousands that never change.
 */
import { lstat, readdir, stat } from 'node:fs/promises';
import { join, sep } from 'node:path';

export type FolderState = 'missing' | 'unreadable' | 'ok';

export interface FileFacts {
  readonly mtimeMs: number;
  readonly size: number;
}

const MAX_DEPTH = 6;
/** Events can be dropped by the system: the whole tree is walked again at least this often. */
const FULL_WALK_MS = 5 * 60 * 1000;
/** More reported paths than this: walking is no more work. */
const MAX_REPORTED = 500;

export class RecentFiles {
  private files = new Map<string, FileFacts>();
  /** Reported since the last listing, relative to the root; null = anything may have changed. */
  private reported: Set<string> | null = null;
  private walkedAt = 0;

  constructor(
    private readonly root: string,
    private readonly accept: (name: string) => boolean,
    private readonly now: () => number,
  ) {}

  /** A watcher event: the path relative to the root, or null when the system did not say. */
  changed(path: string | null): void {
    if (path === null || path === '') this.reported = null;
    else this.reported?.add(path);
    if ((this.reported?.size ?? 0) > MAX_REPORTED) this.reported = null;
  }

  /** The next listing walks the whole tree. */
  reset(): void {
    this.reported = null;
  }

  /** `accept`ed files modified since `since` (symlinks are not followed). */
  async list(
    since: number,
  ): Promise<{ state: FolderState; files: ReadonlyMap<string, FileFacts> }> {
    const reported = this.reported;
    // Whatever is reported from here on belongs to the next listing.
    this.reported = new Set();
    const state = await this.rootState();
    if (state !== 'ok') {
      this.reported = null;
      this.files = new Map();
      return { state, files: this.files };
    }
    const age = this.now() - this.walkedAt;
    const contained =
      reported !== null &&
      age >= 0 &&
      age < FULL_WALK_MS &&
      (await this.lookAgain([...reported], since));
    if (!contained) {
      const walkedAt = this.now();
      const files = new Map<string, FileFacts>();
      await this.walk(this.root, 0, since, files);
      this.files = files;
      this.walkedAt = walkedAt;
    }
    for (const [path, { mtimeMs }] of this.files) if (mtimeMs < since) this.files.delete(path);
    return { state, files: this.files };
  }

  private async rootState(): Promise<FolderState> {
    try {
      return (await stat(this.root)).isDirectory() ? 'ok' : 'missing';
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      return code === 'ENOENT' || code === 'ENOTDIR' ? 'missing' : 'unreadable';
    }
  }

  /** Updates the reported files; false when a folder came, went or moved (walk instead). */
  private async lookAgain(reported: readonly string[], since: number): Promise<boolean> {
    for (const relative of reported) {
      const path = join(this.root, relative);
      const parts = relative.split(sep);
      const info = await lstat(path).catch(() => null);
      if (info?.isDirectory()) return false;
      if (info?.isFile()) {
        if (parts.length > MAX_DEPTH + 1 || !this.accept(parts.at(-1) ?? '')) continue;
        if (info.mtimeMs >= since) this.files.set(path, { mtimeMs: info.mtimeMs, size: info.size });
        else this.files.delete(path);
        continue;
      }
      this.files.delete(path);
      for (const known of this.files.keys()) if (known.startsWith(path + sep)) return false;
    }
    return true;
  }

  private async walk(
    dir: string,
    depth: number,
    since: number,
    files: Map<string, FileFacts>,
  ): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < MAX_DEPTH) await this.walk(path, depth + 1, since, files);
      } else if (entry.isFile() && this.accept(entry.name)) {
        try {
          const info = await stat(path);
          if (info.mtimeMs >= since) files.set(path, { mtimeMs: info.mtimeMs, size: info.size });
        } catch {
          // Vanished meanwhile.
        }
      }
    }
  }
}
