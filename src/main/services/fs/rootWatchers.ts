/**
 * The one recursive watcher per workspace root (SPEC §3.4). Every service that wants to know
 * about changes below a root — the explorer (`WatchHub`) and the quick-open file list
 * (`SearchService`) — subscribes here instead of calling `Host.watch` itself, so a root is
 * watched by exactly one FSEvents stream however many features need it, and the stream is
 * closed as soon as the last subscriber goes. No polling: hosts without `capabilities.watch`
 * cannot be subscribed to (callers refresh on focus / on demand instead).
 */
import { HostError, type Host, type HostWatcher, type WatchListener } from '@shared/host/types';

export interface RootSubscription {
  /** Stops this subscription (the watcher closes with the last one). Idempotent. */
  close(): void;
}

interface Subscriber {
  readonly listener: WatchListener;
  readonly onError: (error: HostError) => void;
}

interface WatchedRoot {
  readonly watcher: HostWatcher;
  readonly subscribers: Set<Subscriber>;
}

const keyOf = (host: Host, root: string): string => `${host.id}\0${root}`;

export class RootWatchers {
  private readonly roots = new Map<string, WatchedRoot>();

  /**
   * Raw change batches below `root` (absolute paths). When the watcher fails (e.g. the root was
   * deleted) every subscriber gets `onError` once and is detached; subscribe again to resume.
   * Throws `unavailable` for hosts that cannot watch.
   */
  subscribe(
    host: Host,
    root: string,
    listener: WatchListener,
    onError: (error: HostError) => void,
  ): RootSubscription {
    if (!host.capabilities.watch)
      throw new HostError('unavailable', 'this host cannot watch folders', root);
    const key = keyOf(host, root);
    let watched = this.roots.get(key);
    if (!watched) {
      const subscribers = new Set<Subscriber>();
      const watcher = host.watch(
        root,
        (paths) => {
          for (const subscriber of [...subscribers]) subscriber.listener(paths);
        },
        (error) => {
          if (this.roots.get(key)?.watcher !== watcher) return;
          this.roots.delete(key);
          watcher.close();
          const failed = [...subscribers];
          subscribers.clear();
          for (const subscriber of failed) subscriber.onError(error);
        },
      );
      watched = { watcher, subscribers };
      this.roots.set(key, watched);
    }
    const subscriber: Subscriber = { listener, onError };
    watched.subscribers.add(subscriber);
    const entry = watched;
    return {
      close: () => {
        if (!entry.subscribers.delete(subscriber)) return;
        if (entry.subscribers.size > 0 || this.roots.get(key) !== entry) return;
        this.roots.delete(key);
        entry.watcher.close();
      },
    };
  }

  /** Roots watched right now as `<host id>\0<root>` (tests, diagnostics). */
  watchedRoots(): string[] {
    return [...this.roots.keys()];
  }

  dispose(): void {
    for (const { watcher, subscribers } of this.roots.values()) {
      subscribers.clear();
      watcher.close();
    }
    this.roots.clear();
  }
}
