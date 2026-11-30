/** Time until a limit resets, as whole units (the status bar item formats them per language). */
export interface CountdownParts {
  readonly days: number;
  readonly hours: number;
  readonly minutes: number;
}

/**
 * Whole days / hours / minutes until `target` (floored to the minute). All zero means "under a
 * minute". null for an unknown time or one that is not in the future.
 */
export function countdownParts(target: number | null, now: number): CountdownParts | null {
  if (target === null || !Number.isFinite(target) || target <= now) return null;
  const total = Math.floor((target - now) / 60_000);
  const days = Math.floor(total / 1440);
  if (days > 0) return { days, hours: Math.floor((total % 1440) / 60), minutes: 0 };
  return { days: 0, hours: Math.floor(total / 60), minutes: total % 60 };
}
