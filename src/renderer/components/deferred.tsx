/**
 * A component whose code lives in its own chunk, for overlays opened from the keyboard (command
 * palette, quick open, SSH dialog). Unlike `React.lazy` + `Suspense`, it never suspends: React 19
 * throttles revealing suspended content by ≈ 300 ms, which made the first ⇧⌘P / ⌘P visibly slow.
 * The chunk is fetched when the browser is idle after start-up (`preloadWhenIdle`) or, at the
 * latest, on first render; until it is there the overlay renders nothing.
 */
import { useEffect, useSyncExternalStore, type ComponentType } from 'react';
import { logWarning } from '../workbench/report';

export interface Deferred<P extends object> {
  readonly Component: ComponentType<P>;
  /** Starts loading the chunk (idempotent; retried after a failure). */
  readonly preload: () => Promise<void>;
}

export function deferred<P extends object>(load: () => Promise<ComponentType<P>>): Deferred<P> {
  let loaded: ComponentType<P> | null = null;
  let pending: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const preload = (): Promise<void> => {
    pending ??= load().then(
      (component) => {
        loaded = component;
        for (const listener of listeners) listener();
      },
      (error: unknown) => {
        pending = null;
        logWarning('cannot load a part of the app', error);
      },
    );
    return pending;
  };
  function DeferredComponent(props: P): React.JSX.Element | null {
    const Loaded = useSyncExternalStore(subscribe, () => loaded);
    useEffect(() => {
      if (!loaded) void preload();
    }, []);
    return Loaded ? <Loaded {...props} /> : null;
  }
  return { Component: DeferredComponent, preload };
}

/** Preloads chunks once the renderer is idle (start-up rendering stays first). */
export function preloadWhenIdle(...parts: readonly Pick<Deferred<object>, 'preload'>[]): void {
  requestIdleCallback(
    () => {
      for (const part of parts) void part.preload();
    },
    { timeout: 5000 },
  );
}
