/**
 * Explorer watching of visible workspace roots, on the shared per-root watcher
 * (`RootWatchers`, FSEvents locally). Events are
 * debounced and coalesced into one `changed` batch; a burst of more than MAX_BATCH paths is
 * reported as the root itself ("re-read everything loaded"). The root's parent folder is watched
 * too (non-recursively) because FSEvents does not report a rename/deletion of the watched root
 * itself: when the root disappears the hub looks for it next to its old place (same inode →
 * renamed/moved) and resumes when it comes back. No polling anywhere.
 */
import { lstat, readdir } from 'node:fs/promises';
import { watch, type FSWatcher } from 'node:fs';
import { HostError, type Host } from '@shared/host/types';
import { basename, dirname, join } from '@shared/explorer/paths';
import type { RootStatus } from '@shared/explorer/types';
import type { RootSubscription, RootWatchers } from './rootWatchers';

export const MAX_BATCH = 2000;

export interface WatchEvents {
  readonly changed: (paths: string[]) => void;
  readonly root: (status: RootStatus) => void;
}

interface Identity {
  readonly dev: number;
  readonly ino: number;
}

interface Watched {
  readonly root: string;
  readonly host: Host;
  readonly events: WatchEvents;
  watcher: RootSubscription | null;
  parentWatcher: FSWatcher | null;
  pending: Set<string>;
  timer: NodeJS.Timeout | null;
  identity: Identity | null;
  status: RootStatus;
  /** Resolves once the watch has started (the status at that point). */
  ready: Promise<RootStatus>;
}

async function identityOf(path: string): Promise<Identity | null> {
  try {
    const stats = await lstat(path);
    return { dev: stats.dev, ino: stats.ino };
  } catch {
    return null;
  }
}

const same = (a: Identity | null, b: Identity | null): boolean =>
  a !== null && b !== null && a.dev === b.dev && a.ino === b.ino;

export class WatchHub {
  private readonly watched = new Map<string, Watched>();

  constructor(
    private readonly roots: RootWatchers,
    private readonly debounceMs = 80,
  ) {}

  /**
   * Starts (or keeps) watching; resolves with the root's status. The entry is registered before
   * anything is awaited, so an `unwatch` (or a second `watch`) arriving meanwhile is honoured.
   */
  watch(id: string, host: Host, root: string, events: WatchEvents): Promise<RootStatus> {
    const existing = this.watched.get(id);
    if (existing?.root === root) return existing.ready;
    if (existing) this.unwatch(id);
    const entry: Watched = {
      root,
      host,
      events,
      watcher: null,
      parentWatcher: null,
      pending: new Set(),
      timer: null,
      identity: null,
      status: { kind: 'ok' },
      ready: Promise.resolve({ kind: 'ok' }),
    };
    this.watched.set(id, entry);
    entry.ready = this.start(id, entry);
    return entry.ready;
  }

  private async start(id: string, entry: Watched): Promise<RootStatus> {
    if (!entry.host.capabilities.watch) return entry.status;
    entry.identity = await identityOf(entry.root);
    // Unwatched (or replaced by another root) while the identity was read: start nothing.
    if (!this.current(id, entry)) return entry.status;
    this.watchParent(id, entry);
    if (entry.identity) this.startTree(id, entry);
    else await this.rootGone(id, entry);
    return entry.status;
  }

  unwatch(id: string): void {
    const entry = this.watched.get(id);
    if (!entry) return;
    this.watched.delete(id);
    entry.watcher?.close();
    entry.parentWatcher?.close();
    if (entry.timer) clearTimeout(entry.timer);
  }

  dispose(): void {
    for (const id of [...this.watched.keys()]) this.unwatch(id);
  }

  private current(id: string, entry: Watched): boolean {
    return this.watched.get(id) === entry;
  }

  private startTree(id: string, entry: Watched): void {
    try {
      entry.watcher = this.roots.subscribe(
        entry.host,
        entry.root,
        (paths) => {
          for (const path of paths) entry.pending.add(path);
          entry.timer ??= setTimeout(() => {
            entry.timer = null;
            this.flush(id, entry);
          }, this.debounceMs);
        },
        () => {
          entry.watcher = null;
          void this.check(id, entry);
        },
      );
    } catch (error) {
      // Gone between the identity check and the watch: report it like any other disappearance.
      entry.watcher = null;
      if (error instanceof HostError && error.code === 'not-found') void this.rootGone(id, entry);
    }
  }

  private watchParent(id: string, entry: Watched): void {
    const name = basename(entry.root);
    try {
      entry.parentWatcher = watch(dirname(entry.root), (_event, filename) => {
        if (filename === null || filename === name || entry.status.kind !== 'ok')
          void this.check(id, entry);
      });
      entry.parentWatcher.on('error', () => {
        entry.parentWatcher?.close();
        entry.parentWatcher = null;
      });
    } catch {
      // The parent cannot be watched (gone, no permission): root changes are found on refresh.
    }
  }

  private flush(id: string, entry: Watched): void {
    if (!this.current(id, entry)) return;
    const paths = [...entry.pending];
    entry.pending.clear();
    entry.events.changed(paths.length > MAX_BATCH ? [entry.root] : paths);
  }

  /** Re-evaluates the root: gone, moved, or back. */
  private async check(id: string, entry: Watched): Promise<void> {
    const identity = await identityOf(entry.root);
    if (!this.current(id, entry)) return;
    if (identity !== null) {
      // Back, or replaced by another folder at the same path (e.g. deleted and re-cloned).
      const replaced = !same(identity, entry.identity);
      if (entry.status.kind === 'ok' && !replaced) return;
      entry.identity = identity;
      entry.status = { kind: 'ok' };
      entry.watcher?.close();
      this.startTree(id, entry);
      entry.events.root(entry.status);
      entry.events.changed([entry.root]);
      return;
    }
    await this.rootGone(id, entry);
  }

  private async rootGone(id: string, entry: Watched): Promise<void> {
    entry.watcher?.close();
    entry.watcher = null;
    let status: RootStatus = { kind: 'missing' };
    if (entry.identity) {
      const parent = dirname(entry.root);
      try {
        for (const name of await readdir(parent)) {
          if (same(await identityOf(join(parent, name)), entry.identity)) {
            status = { kind: 'moved', path: join(parent, name) };
            break;
          }
        }
      } catch {
        // The parent is gone too.
      }
    }
    if (!this.current(id, entry)) return;
    if (status.kind === entry.status.kind && status.kind === 'missing') return;
    entry.status = status;
    entry.events.root(status);
  }
}
