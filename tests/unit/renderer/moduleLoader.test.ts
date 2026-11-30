import { describe, expect, it, vi } from 'vitest';
import { moduleLoader } from '../../../src/renderer/features/terminal/engine';

/** A promise the test settles by hand. */
function controlled<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe('moduleLoader (the lazily loaded terminal engine)', () => {
  it('imports once, however often it is asked, and tells subscribers when it is ready', async () => {
    const module = controlled<{ value: number }>();
    const importer = vi.fn(() => module.promise);
    const loader = moduleLoader(importer, vi.fn());
    const listener = vi.fn();
    loader.subscribe(listener);
    expect(loader.status()).toBe('loading');
    expect(loader.current()).toBeNull();

    const first = loader.load();
    const second = loader.load();
    expect(second).toBe(first);
    module.resolve({ value: 42 });
    await first;

    expect(importer).toHaveBeenCalledTimes(1);
    expect(loader.status()).toBe('ready');
    expect(loader.current()).toEqual({ value: 42 });
    expect(listener).toHaveBeenCalledTimes(1);
    await loader.load();
    expect(importer).toHaveBeenCalledTimes(1);
  });

  it('reports a failed load, never rejects, and loads again when asked', async () => {
    const failure = new Error('chunk missing');
    const importer = vi
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(failure)
      .mockResolvedValueOnce('engine');
    const onError = vi.fn();
    const loader = moduleLoader(importer, onError);
    const statuses: string[] = [];
    loader.subscribe(() => statuses.push(loader.status()));

    await expect(loader.load()).resolves.toBeUndefined();
    expect(loader.status()).toBe('failed');
    expect(loader.error()).toBe(failure);
    expect(onError).toHaveBeenCalledWith(failure);

    await loader.load();
    expect(importer).toHaveBeenCalledTimes(2);
    expect(loader.status()).toBe('ready');
    expect(loader.error()).toBeNull();
    expect(loader.current()).toBe('engine');
    expect(statuses).toEqual(['failed', 'loading', 'ready']);
  });

  it('stops notifying a listener that unsubscribed', async () => {
    const loader = moduleLoader(() => Promise.resolve(1), vi.fn());
    const listener = vi.fn();
    const unsubscribe = loader.subscribe(listener);
    unsubscribe();
    await loader.load();
    expect(listener).not.toHaveBeenCalled();
    expect(loader.status()).toBe('ready');
  });
});
