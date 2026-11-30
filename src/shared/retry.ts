/**
 * A loader that remembers success, not failure: `x ??= import()` keeps a rejected promise for
 * good, so a chunk that failed once (an update replaced the bundle, a file system hiccup) could
 * never load again. Here the next call after a failure loads anew.
 */
export function retryingLoader<T>(
  load: () => Promise<T>,
  onError: (error: unknown) => void = () => undefined,
): () => Promise<T> {
  let pending: Promise<T> | null = null;
  return () => {
    pending ??= load().catch((error: unknown) => {
      pending = null;
      onError(error);
      throw error;
    });
    return pending;
  };
}
