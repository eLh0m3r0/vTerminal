/**
 * Pace of a limit window: how much of its period has passed, how that compares with the share
 * used, and where the average rate so far leads. Pure and local: only the window's length, its
 * reset time and the used percentage.
 */
import type { LimitWindowView } from './limits';

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;
/** Below this share of the window nothing reliable can be said about the rate. */
export const MIN_ELAPSED = 0.02;
/** Within this many percentage points of the even pace counts as "on pace". */
export const ON_PACE_POINTS = 1;

const WORDS: Readonly<Record<string, number>> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  twelve: 12,
  fourteen: 14,
  thirty: 30,
};

/**
 * The length of a window from its key: `five_hour` = 5 h, `seven_day` = 7 days, other keys by
 * their leading number (word or digit) and `hour(s)` / `day(s)` ("three_day_x", "12_hours",
 * "5h", "7d"); `weekly` / `week` = 7 days. null when it cannot be told.
 */
export function windowLengthMs(key: string): number | null {
  const parts = key
    .toLowerCase()
    .split(/[_.\-\s]+/)
    .filter(Boolean);
  const first = parts[0];
  if (first === undefined) return null;
  if (first === 'weekly' || first === 'week') return 7 * DAY_MS;
  const short = /^(\d{1,3})([hd])$/.exec(first);
  if (short?.[1] && short[2]) return Number(short[1]) * (short[2] === 'h' ? HOUR_MS : DAY_MS);
  const amount = /^\d{1,3}$/.test(first) ? Number(first) : WORDS[first];
  const unit = parts[1];
  if (amount === undefined || amount <= 0 || unit === undefined) return null;
  if (/^hours?$/.test(unit)) return amount * HOUR_MS;
  if (/^days?$/.test(unit)) return amount * DAY_MS;
  return null;
}

/** The share (0–1) of the window that has passed; null without a window length or reset time. */
export function elapsedFraction(
  resetsAt: number | null,
  lengthMs: number | null,
  now: number,
): number | null {
  if (resetsAt === null || lengthMs === null || lengthMs <= 0 || resetsAt <= now) return null;
  return Math.min(1, Math.max(0, (now - (resetsAt - lengthMs)) / lengthMs));
}

export interface Pace {
  readonly elapsed: number;
  /** Used share minus elapsed share, in percentage points: negative is under pace. */
  readonly difference: number;
  readonly state: 'under' | 'on' | 'over';
  /** Percent used at the reset if the average rate so far continues (can exceed 100). */
  readonly projected: number;
  /** Time until the limit is used up at that rate; null when it lasts until the reset. */
  readonly runsOutInMs: number | null;
}

/** Pace of a window; null when `used` is 0, too early in the window, or reset time unknown/past. */
export function paceOf(
  used: number,
  resetsAt: number | null,
  lengthMs: number | null,
  now: number,
): Pace | null {
  const elapsed = elapsedFraction(resetsAt, lengthMs, now);
  if (elapsed === null || lengthMs === null || elapsed < MIN_ELAPSED || !(used > 0)) return null;
  const difference = used - elapsed * 100;
  const projected = used / elapsed;
  return {
    elapsed,
    difference,
    state: Math.abs(difference) <= ON_PACE_POINTS ? 'on' : difference < 0 ? 'under' : 'over',
    projected,
    runsOutInMs: projected >= 100 && used < 100 ? (elapsed * lengthMs * (100 - used)) / used : null,
  };
}

export type PaceTone = 'ok' | 'warn' | 'critical';

/** Bar colour: critical from 95 %, warning from 80 % or when over the even pace. */
export function paceTone(used: number, pace: Pace | null): PaceTone {
  if (used >= 95) return 'critical';
  if (used >= 80 || pace?.state === 'over') return 'warn';
  return 'ok';
}

/** Window length of a Claude limit window (by its key). */
export function limitWindowLength(window: LimitWindowView): number | null {
  if (window.kind === 'fiveHour') return 5 * HOUR_MS;
  if (window.kind === 'sevenDay') return 7 * DAY_MS;
  return window.kind === 'spend' ? null : windowLengthMs(window.key);
}
