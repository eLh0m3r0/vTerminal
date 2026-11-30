import { describe, expect, it, vi } from 'vitest';
import { retryingLoader } from '@shared/retry';

describe('retryingLoader (round 2 Low: a failed chunk was cached forever)', () => {
  it('remembers success, forgets failure, and reports it', async () => {
    let attempts = 0;
    const onError = vi.fn();
    const load = retryingLoader(() => {
      attempts += 1;
      return attempts === 1
        ? Promise.reject(new Error('chunk missing'))
        : Promise.resolve(attempts);
    }, onError);
    await expect(load()).rejects.toThrow('chunk missing');
    expect(onError).toHaveBeenCalledTimes(1);
    expect(await load()).toBe(2);
    expect(await load()).toBe(2);
    expect(attempts).toBe(2);
  });

  it('concurrent callers share one load', async () => {
    let attempts = 0;
    const load = retryingLoader(async () => {
      attempts += 1;
      await Promise.resolve();
      return 'ok';
    });
    expect(await Promise.all([load(), load(), load()])).toEqual(['ok', 'ok', 'ok']);
    expect(attempts).toBe(1);
  });
});
