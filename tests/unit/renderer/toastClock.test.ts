import { describe, expect, it } from 'vitest';
import { AUTO_DISMISS_MS, ToastClock } from '../../../src/renderer/features/notices/toastClock';

describe('toast deadlines (A13)', () => {
  it('a toast is due 5 s after it appeared, however late the timer fires', () => {
    let now = 1000;
    const clock = new ToastClock(() => now);
    clock.sync([
      { id: 'a', level: 'info' },
      { id: 'e', level: 'error' },
    ]);
    expect(clock.next()).toBe(AUTO_DISMISS_MS);
    now += AUTO_DISMISS_MS - 1;
    expect(clock.due()).toEqual([]);
    // A throttled window: nothing ran for a minute — the toast is overdue, errors never are.
    now += 60_000;
    expect(clock.due()).toEqual(['a']);
    expect(clock.next()).toBe(0);
  });

  it('a repeat (higher count) starts again; hovering pauses, leaving gives full time', () => {
    let now = 0;
    const clock = new ToastClock(() => now);
    clock.sync([{ id: 'a', level: 'warning' }]);
    now = 4000;
    clock.sync([{ id: 'a', level: 'warning', count: 2 }]);
    expect(clock.next()).toBe(AUTO_DISMISS_MS);
    clock.setPaused(true);
    now = 60_000;
    expect([clock.due(), clock.next()]).toEqual([[], null]);
    clock.sync([
      { id: 'a', level: 'warning', count: 2 },
      { id: 'b', level: 'info' },
    ]);
    expect(clock.next()).toBeNull();
    clock.setPaused(false);
    expect(clock.next()).toBe(AUTO_DISMISS_MS);
    // Gone toasts are forgotten.
    clock.sync([]);
    expect(clock.next()).toBeNull();
  });
});

describe('sticky toasts', () => {
  it('stay until dismissed, like errors ("update ready")', () => {
    let now = 0;
    const clock = new ToastClock(() => now);
    clock.sync([
      { id: 'ready', level: 'info', sticky: true },
      { id: 'a', level: 'info' },
    ]);
    now = 60_000;
    expect(clock.due()).toEqual(['a']);
    clock.sync([{ id: 'ready', level: 'info', sticky: true }]);
    clock.setPaused(true);
    clock.setPaused(false);
    expect(clock.next()).toBeNull();
  });
});

describe('toast deadlines on a clock that jumps (round 3, N14)', () => {
  it('the default clock is monotonic, not the wall clock', () => {
    const clock = new ToastClock();
    const wall = Date.now;
    try {
      clock.sync([{ id: 'a', level: 'info' }]);
      // The system clock is set back by a day: the toast still leaves on time.
      Date.now = () => wall() - 86_400_000;
      expect(clock.next()).toBeLessThanOrEqual(AUTO_DISMISS_MS);
      expect(clock.next()).toBeGreaterThan(AUTO_DISMISS_MS - 1000);
    } finally {
      Date.now = wall;
    }
  });

  it('a clock set back by a day does not keep a toast up for a day', () => {
    let now = 10_000_000_000;
    const clock = new ToastClock(() => now);
    clock.sync([{ id: 'a', level: 'info' }]);
    now -= 86_400_000;
    expect(clock.next()).toBe(AUTO_DISMISS_MS);
    now += AUTO_DISMISS_MS;
    expect(clock.due()).toEqual(['a']);
  });

  /**
   * What Toasts.tsx does: wait `next()` (a browser fires a timeout over 2^31 - 1 ms at once),
   * dismiss what is due, repeat. Counts the runs in the first simulated seconds.
   */
  function runs(clock: ToastClock, advance: (ms: number) => void, seconds: number): number {
    let count = 0;
    let elapsed = 0;
    let shown = [{ id: 'a', level: 'info' as const }];
    while (elapsed < seconds * 1000 && count < 10_000) {
      clock.sync(shown);
      const due = clock.due();
      shown = shown.filter((toast) => !due.includes(toast.id));
      clock.sync(shown);
      const wait = clock.next();
      count += 1;
      if (wait === null) break;
      const fires = wait > 2 ** 31 - 1 ? 4 : Math.max(4, wait);
      elapsed += fires;
      advance(fires);
    }
    return count;
  }

  it('a jump far forward or back (past what setTimeout takes) causes no re-render loop', () => {
    for (const jump of [-30 * 86_400_000, 30 * 86_400_000, Number.NaN]) {
      let now = 0;
      const clock = new ToastClock(() => now);
      clock.sync([{ id: 'a', level: 'info' }]);
      now += jump;
      // A loop would run thousands of times; at worst (a NaN clock) it checks every 5 s.
      expect(runs(clock, (ms) => (now += ms), 20)).toBeLessThanOrEqual(5);
    }
  });

  it('next() is never more than the normal time, whatever the clock says', () => {
    let now = 0;
    const clock = new ToastClock(() => now);
    clock.sync([{ id: 'a', level: 'info' }]);
    for (const value of [-1e15, 1e15, Number.POSITIVE_INFINITY, Number.NaN]) {
      now = value;
      const wait = clock.next();
      expect(wait !== null && wait >= 0 && wait <= AUTO_DISMISS_MS).toBe(true);
    }
  });
});
