/**
 * Change notification for open documents on hosts that can watch (local): one non-recursive
 * FSEvents watcher per directory that contains an open document, shared by every document in it
 * and closed when the last one goes. Watching the directory (not the file) survives atomic
 * replaces by other editors (write temp + rename), which swap the file's inode.
 *
 * A folder that cannot be watched (missing, or its watcher failed) is tried again whenever the set
 * changes and every few seconds; once it can be, its documents are reported as changed, since
 * nothing was noticed meanwhile.
 *
 * Events are debounced per path; consumers re-read the file and decide what changed.
 */
import { watch as fsWatch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';

export type WatchFactory = (
  directory: string,
  onEvent: (name: string | null) => void,
  onError: () => void,
) => { close(): void };

export const nodeWatchFactory: WatchFactory = (directory, onEvent, onError) => {
  const watcher: FSWatcher = fsWatch(directory, { persistent: false }, (_event, name) => {
    onEvent(typeof name === 'string' ? name : null);
  });
  watcher.on('error', onError);
  return watcher;
};

interface DirectoryWatch {
  readonly handle: { close(): void } | null;
  /** Watched file name → the reported paths it stands for (a symlink's target maps back). */
  readonly names: Map<string, Set<string>>;
}

export class DocumentWatcher {
  private readonly directories = new Map<string, DirectoryWatch>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private retryTimer: NodeJS.Timeout | null = null;

  constructor(
    private readonly factory: WatchFactory,
    private readonly onChange: (path: string) => void,
    private readonly debounceMs = 60,
    private readonly retryMs = 5000,
  ) {}

  /**
   * Replaces the watched set. Each entry is the path to report plus the real file locations to
   * watch for it (the path itself and, for symlinks, the resolved target).
   */
  set(entries: readonly { readonly path: string; readonly locations: readonly string[] }[]): void {
    const wanted = new Map<string, Map<string, Set<string>>>();
    for (const { path, locations } of entries) {
      for (const location of new Set(locations)) {
        const directory = dirname(location);
        const names = wanted.get(directory) ?? new Map<string, Set<string>>();
        wanted.set(directory, names);
        const reported = names.get(basename(location)) ?? new Set<string>();
        names.set(basename(location), reported);
        reported.add(path);
      }
    }
    for (const [directory, watch] of this.directories) {
      if (!wanted.has(directory)) {
        watch.handle?.close();
        this.directories.delete(directory);
      }
    }
    for (const [directory, names] of wanted) {
      const existing = this.directories.get(directory);
      if (existing) {
        existing.names.clear();
        for (const [name, paths] of names) existing.names.set(name, paths);
        continue;
      }
      this.directories.set(directory, { handle: this.open(directory), names });
    }
    this.retry();
  }

  /** Tries the folders without a watcher again, now and (while there are any) in a while. */
  private retry(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    let missing = false;
    for (const [directory, watch] of [...this.directories]) {
      if (watch.handle) continue;
      const handle = this.open(directory);
      if (handle) {
        this.directories.set(directory, { handle, names: watch.names });
        this.event(directory, null);
      } else missing = true;
    }
    if (missing) this.retryLater();
  }

  private retryLater(): void {
    this.retryTimer ??= setTimeout(() => {
      this.retry();
    }, this.retryMs).unref();
  }

  private open(directory: string): { close(): void } | null {
    try {
      return this.factory(
        directory,
        (name) => {
          this.event(directory, name);
        },
        () => {
          // The directory went away (deleted/renamed): every document in it changed.
          this.event(directory, null);
          const watch = this.directories.get(directory);
          watch?.handle?.close();
          if (watch) this.directories.set(directory, { handle: null, names: watch.names });
          this.retryLater();
        },
      );
    } catch {
      // Missing or not watchable: tried again (see `retry`).
      return null;
    }
  }

  private event(directory: string, name: string | null): void {
    const watch = this.directories.get(directory);
    if (!watch) return;
    const paths =
      name === null
        ? [...watch.names.values()].flatMap((set) => [...set])
        : [...(watch.names.get(name) ?? [])];
    for (const path of paths) this.schedule(path);
  }

  private schedule(path: string): void {
    const previous = this.timers.get(path);
    if (previous) clearTimeout(previous);
    this.timers.set(
      path,
      setTimeout(() => {
        this.timers.delete(path);
        this.onChange(path);
      }, this.debounceMs),
    );
  }

  /** Directories currently watched (tests, diagnostics). */
  watchedDirectories(): string[] {
    return [...this.directories].filter(([, watch]) => watch.handle !== null).map(([dir]) => dir);
  }

  dispose(): void {
    for (const watch of this.directories.values()) watch.handle?.close();
    this.directories.clear();
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
}
