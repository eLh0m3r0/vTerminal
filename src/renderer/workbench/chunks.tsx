/**
 * Code loaded on demand that survives a failed load (a bundle replaced by an update while the
 * window runs, a file system hiccup). `React.lazy` and `x ??= import()` both remember a rejected
 * import for good — an editor or a workspace could then never be closed again. Here a failure is
 * reported and the next use loads again.
 */
import {
  createElement,
  lazy,
  useEffect,
  useSyncExternalStore,
  type ComponentProps,
  type ComponentType,
  type LazyExoticComponent,
} from 'react';
import { retryingLoader } from '@shared/retry';
import { logWarning } from './report';

/** `load` once it succeeded; after a failure (reported) the next call tries again. */
export function reloadable<T>(load: () => Promise<T>, what: string): () => Promise<T> {
  return retryingLoader(load, (error) => {
    logWarning(`cannot load ${what}`, error);
  });
}

const failed = new Set<() => void>();

/**
 * Like `React.lazy`, but a chunk that failed to load is loaded again after
 * `retryFailedChunks()` (an error boundary's "Try Again") instead of failing forever.
 */
// `any` is React.lazy's own bound: component props are contravariant, `unknown` would reject them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function retryableLazy<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  what: string,
): (props: ComponentProps<T>) => React.JSX.Element {
  let current: LazyExoticComponent<T>;
  const make = (): LazyExoticComponent<T> =>
    lazy(() =>
      load().catch((error: unknown) => {
        failed.add(reset);
        logWarning(`cannot load ${what}`, error);
        throw error;
      }),
    );
  const reset = (): void => {
    current = make();
  };
  current = make();
  function Retryable(props: ComponentProps<T>): React.JSX.Element {
    return createElement(current, props);
  }
  Retryable.displayName = `Retryable(${what})`;
  return Retryable;
}

/**
 * Like `retryableLazy`, but never suspends: until the chunk is there it renders `placeholder`
 * (in the same frame — React 19 holds back a suspended fallback by about 300 ms, which left a
 * freshly opened item looking frozen). A failed load is thrown to the nearest error boundary,
 * whose "Try Again" (`retryFailedChunks`) loads it again. `preload` fetches it ahead of use.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function immediateLazy<T extends ComponentType<any>>(
  load: () => Promise<{ default: T }>,
  what: string,
  placeholder: (props: ComponentProps<T>) => React.JSX.Element,
): ((props: ComponentProps<T>) => React.JSX.Element) & { preload: () => Promise<void> } {
  let loaded: T | null = null;
  let error: unknown = null;
  let pending: Promise<void> | null = null;
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of listeners) listener();
  };
  const reset = (): void => {
    error = null;
    pending = null;
    notify();
  };
  const preload = (): Promise<void> => {
    pending ??= load().then(
      (module) => {
        loaded = module.default;
        notify();
      },
      (cause: unknown) => {
        error = cause;
        failed.add(reset);
        logWarning(`cannot load ${what}`, cause);
        notify();
      },
    );
    return pending;
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  // `loaded` and `error` only change together with a notification; a version keeps it a snapshot.
  let version = 0;
  listeners.add(() => {
    version += 1;
  });
  function Immediate(props: ComponentProps<T>): React.JSX.Element {
    useSyncExternalStore(subscribe, () => version);
    useEffect(() => {
      if (!loaded && error === null) void preload();
    });
    if (error !== null) throw error instanceof Error ? error : new Error(`cannot load ${what}`);
    return loaded ? createElement(loaded, props) : placeholder(props);
  }
  Immediate.displayName = `Immediate(${what})`;
  return Object.assign(Immediate, { preload });
}

/** Every part whose code failed to load loads again the next time it is shown. */
export function retryFailedChunks(): void {
  for (const reset of failed) reset();
  failed.clear();
}
