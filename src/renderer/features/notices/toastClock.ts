/**
 * When toasts leave (A13). Info and warnings leave 5 s after they appear (or after the pointer
 * or keyboard left them; errors and sticky toasts stay until dismissed). The deadline is wall-clock time, not a
 * timer's promise: Chromium throttles timers of a window that is hidden or covered (up to once a
 * minute after a while), so a toast could outlive its 5 s by far. The view checks deadlines
 * when its timer fires *and* whenever the window comes back (focus, visibility): an overdue
 * toast is gone before anyone looks at it.
 *
 * The clock is monotonic (`performance.now()`, review round 3, N14): setting the system clock
 * back must not keep a toast up for as long, and a jump forward must not end in a timer longer
 * than `setTimeout` takes (which fires at once — a re-render loop). Whatever the clock does, no
 * deadline lies further ahead than AUTO_DISMISS_MS, and `next()` never says more than that.
 */
export const AUTO_DISMISS_MS = 5000;

export interface ClockToast {
  readonly id: string;
  readonly level: 'info' | 'warning' | 'error';
  readonly count?: number | undefined;
  readonly sticky?: boolean | undefined;
}

export class ToastClock {
  /** Deadline (on `now`'s clock) per toast id; absent while paused or for errors. */
  private readonly deadlines = new Map<string, number>();
  /** Which version (count) of a toast its deadline belongs to: a repeat starts it again. */
  private readonly versions = new Map<string, number>();
  private paused = false;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** The deadlines, after pulling in any that lie too far ahead (the clock went back). */
  private current(): Map<string, number> {
    const now = this.now();
    for (const [id, deadline] of this.deadlines)
      if (!(deadline - now <= AUTO_DISMISS_MS)) this.deadlines.set(id, now + AUTO_DISMISS_MS);
    return this.deadlines;
  }

  /** Takes the toasts on screen; new ones and repeated ones get a fresh deadline. */
  sync(toasts: readonly ClockToast[]): void {
    const ids = new Set(toasts.map((toast) => toast.id));
    for (const id of [...this.versions.keys()])
      if (!ids.has(id)) {
        this.versions.delete(id);
        this.deadlines.delete(id);
      }
    for (const toast of toasts) {
      if (toast.level === 'error' || toast.sticky === true) continue;
      const version = toast.count ?? 1;
      if (this.versions.get(toast.id) === version) continue;
      this.versions.set(toast.id, version);
      if (!this.paused) this.deadlines.set(toast.id, this.now() + AUTO_DISMISS_MS);
    }
  }

  /** Hovered or focused: nothing leaves. Afterwards every toast gets its full time again. */
  setPaused(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    this.deadlines.clear();
    if (!paused)
      for (const id of this.versions.keys()) this.deadlines.set(id, this.now() + AUTO_DISMISS_MS);
  }

  /** Toasts whose time is up. */
  due(): string[] {
    const deadlines = this.current();
    const now = this.now();
    return [...deadlines].filter(([, deadline]) => deadline <= now).map(([id]) => id);
  }

  /** Milliseconds until the next deadline, or null when none runs. */
  next(): number | null {
    const deadlines = this.current();
    if (deadlines.size === 0) return null;
    const wait = Math.min(...deadlines.values()) - this.now();
    // NaN or anything absurd (a broken clock) waits the normal time, never 0 in a loop.
    return Number.isFinite(wait) ? Math.min(AUTO_DISMISS_MS, Math.max(0, wait)) : AUTO_DISMISS_MS;
  }
}
