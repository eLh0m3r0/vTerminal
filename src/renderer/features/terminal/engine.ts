/**
 * A module that lives in a chunk of its own, with a state React can subscribe to
 * (`useSyncExternalStore`). The terminal engine (xterm.js, its addons and the controller) is one:
 * it is ≈ 360 KiB, so it is not part of the initial renderer chunk. index.html preloads it next
 * to the entry chunk (`preloadChunks` in electron.vite.config.ts) and boot starts loading it
 * before its first IPC round trip, so it is there by the time the first terminal renders.
 */

export type ModuleStatus = 'loading' | 'ready' | 'failed';

export interface ModuleLoader<T> {
  /** Starts loading (idempotent; a failed load starts again). Never rejects: see `status`. */
  readonly load: () => Promise<void>;
  /** The module once it is loaded. */
  readonly current: () => T | null;
  readonly status: () => ModuleStatus;
  /** Why the last load failed (`status() === 'failed'`). */
  readonly error: () => unknown;
  readonly subscribe: (listener: () => void) => () => void;
}

export function moduleLoader<T>(
  importer: () => Promise<T>,
  onError: (error: unknown) => void,
): ModuleLoader<T> {
  let loaded: T | null = null;
  let pending: Promise<void> | null = null;
  let status: ModuleStatus = 'loading';
  let failure: unknown = null;
  const listeners = new Set<() => void>();
  const set = (next: ModuleStatus, error: unknown = null): void => {
    status = next;
    failure = error;
    for (const listener of listeners) listener();
  };
  const load = (): Promise<void> => {
    if (pending) return pending;
    if (status === 'failed') set('loading');
    pending = importer().then(
      (module) => {
        loaded = module;
        set('ready');
      },
      (error: unknown) => {
        pending = null;
        onError(error);
        set('failed', error);
      },
    );
    return pending;
  };
  return {
    load,
    current: () => loaded,
    status: () => status,
    error: () => failure,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
