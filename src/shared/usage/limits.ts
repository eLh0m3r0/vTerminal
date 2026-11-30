/**
 * Claude Code's subscription limits as the opt-in status line hook saves them. Claude Code hands
 * its `statusLine` command a JSON document on stdin with a `rate_limits` object (five_hour,
 * seven_day, and for gateways spend_limit), each window `{used_percentage, resets_at}` (epoch
 * seconds). The hook (resources/claude-status-hook.sh) keeps only that object and a capture time:
 *
 *   {"captured_at":1795670000,"rate_limits":{"five_hour":{"used_percentage":23.5,"resets_at":1795680000},…}}
 *
 * Nothing is assumed beyond "a window is an object with a numeric used_percentage 0–100 and an
 * optional resets_at (epoch seconds or ISO string)"; unknown windows (model-specific ones) are
 * shown with a label derived from their key.
 */

export type LimitKind = 'fiveHour' | 'sevenDay' | 'spend' | 'other';

export interface LimitWindowView {
  readonly key: string;
  readonly kind: LimitKind;
  /** Readable label derived from the key ("seven_day_opus" -> "Opus"); for `other` only. */
  readonly name: string;
  readonly usedPercent: number;
  readonly resetsAt: number | null;
  /** The window has reset since it was captured: its percentage no longer applies. */
  readonly stale: boolean;
}

export interface ClaudeLimits {
  /** When the hook captured the numbers. */
  readonly asOf: number;
  /** Older than {@link LIMITS_MAX_AGE_MS}: nothing here is current. */
  readonly stale: boolean;
  readonly windows: readonly LimitWindowView[];
}

export const LIMITS_MAX_AGE_MS = 6 * 3_600_000;
const FUTURE_SLACK_MS = 5 * 60_000;
const MAX_WINDOWS = 12;
const KEY = /^[A-Za-z0-9_.-]{1,48}$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Epoch seconds (or milliseconds) or an ISO string -> epoch ms; null when not a sane time. */
export function parseResetTime(value: unknown): number | null {
  let ms: number;
  if (typeof value === 'number' && Number.isFinite(value)) ms = value < 1e11 ? value * 1000 : value;
  else if (typeof value === 'string' && value.length <= 40) ms = Date.parse(value);
  else return null;
  // 2001..2200
  return Number.isFinite(ms) && ms > 1e12 && ms < 7.3e12 ? Math.round(ms) : null;
}

export function limitKind(key: string): LimitKind {
  if (key === 'five_hour') return 'fiveHour';
  if (key === 'seven_day') return 'sevenDay';
  if (key === 'spend_limit') return 'spend';
  return 'other';
}

/** "seven_day_opus" -> "Opus", "fable-weekly" -> "Fable weekly". */
export function limitName(key: string): string {
  const stripped = key
    .replace(/^(five_hour|seven_day|weekly|week|7d|5h)[_.-]?/i, '')
    .replace(/[_.-]?(limit|limits)$/i, '');
  const words = (stripped || key).split(/[_.-]+/).filter(Boolean);
  return words
    .map((word, i) => (i === 0 ? word.charAt(0).toUpperCase() + word.slice(1) : word))
    .join(' ');
}

/**
 * Validates the hook's file strictly. Returns null for anything not understood (wrong shape,
 * a capture time in the future beyond clock slack, no valid window). Invalid single windows
 * are dropped, never repaired.
 */
export function parseClaudeLimits(text: string, now: number): ClaudeLimits | null {
  if (text.length > 64 * 1024) return null;
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObject(root) || !isObject(root.rate_limits)) return null;
  const captured = parseResetTime(root.captured_at);
  if (captured === null || captured > now + FUTURE_SLACK_MS) return null;
  const windows: LimitWindowView[] = [];
  for (const [key, value] of Object.entries(root.rate_limits)) {
    if (windows.length >= MAX_WINDOWS) break;
    if (!KEY.test(key) || !isObject(value)) continue;
    const used = value.used_percentage;
    if (typeof used !== 'number' || !Number.isFinite(used) || used < 0 || used > 100) continue;
    const resetsAt = value.resets_at === undefined ? null : parseResetTime(value.resets_at);
    const kind = limitKind(key);
    windows.push({
      key,
      kind,
      name: kind === 'other' ? limitName(key) : '',
      usedPercent: used,
      resetsAt,
      stale: resetsAt !== null && resetsAt <= now,
    });
  }
  if (windows.length === 0) return null;
  const order = { fiveHour: 0, sevenDay: 1, other: 2, spend: 3 } as const;
  windows.sort((a, b) => order[a.kind] - order[b.kind] || a.key.localeCompare(b.key));
  return { asOf: captured, stale: now - captured > LIMITS_MAX_AGE_MS, windows };
}

/**
 * Merges the files of all Claude Code sessions (each holds the limits as that session last saw
 * them) into one view, per window key:
 *  - entries that fail validation, and windows whose `resets_at` is missing or not in the future
 *    (that window has already reset: an idle session's view of it says nothing about the current
 *    one), are ignored;
 *  - of the rest the greatest `resets_at` wins, and for an equal `resets_at` the greatest
 *    `used_percentage` (usage within one window only grows).
 * `asOf` is the latest `captured_at` among the sessions that reported a winning value: "last
 * reported by Claude Code". It is not when the percentage was measured (an idle session keeps
 * re-reporting old numbers with a fresh capture time), so the UI says "reported", not "as of".
 * Returns null when no window survives.
 */
export function mergeClaudeLimits(texts: readonly string[], now: number): ClaudeLimits | null {
  const best = new Map<string, { view: LimitWindowView; captured: number }>();
  for (const text of texts) {
    const parsed = parseClaudeLimits(text, now);
    if (!parsed) continue;
    for (const view of parsed.windows) {
      if (view.resetsAt === null || view.resetsAt <= now) continue;
      const have = best.get(view.key);
      const win =
        !have ||
        view.resetsAt > (have.view.resetsAt ?? 0) ||
        (view.resetsAt === have.view.resetsAt && view.usedPercent > have.view.usedPercent);
      if (win) best.set(view.key, { view, captured: parsed.asOf });
      else if (
        have.view.resetsAt === view.resetsAt &&
        have.view.usedPercent === view.usedPercent &&
        parsed.asOf > have.captured
      )
        have.captured = parsed.asOf;
    }
  }
  if (best.size === 0) return null;
  const order = { fiveHour: 0, sevenDay: 1, other: 2, spend: 3 } as const;
  const entries = [...best.values()];
  const windows = entries
    .map((entry) => entry.view)
    .sort((a, b) => order[a.kind] - order[b.kind] || a.key.localeCompare(b.key))
    .slice(0, MAX_WINDOWS);
  const asOf = Math.max(...entries.map((entry) => entry.captured));
  return { asOf, stale: now - asOf > LIMITS_MAX_AGE_MS, windows };
}

/** Windows that may be shown as current (file fresh, window not yet reset). */
export function currentWindows(limits: ClaudeLimits | null): readonly LimitWindowView[] {
  return limits && !limits.stale ? limits.windows.filter((w) => !w.stale) : [];
}

/** Re-evaluates staleness for a later `now`. */
export function limitsAt(limits: ClaudeLimits | null, now: number): ClaudeLimits | null {
  if (!limits) return null;
  return {
    asOf: limits.asOf,
    stale: now - limits.asOf > LIMITS_MAX_AGE_MS,
    windows: limits.windows.map((w) => ({
      ...w,
      stale: w.resetsAt !== null && w.resetsAt <= now,
    })),
  };
}

/** Bridge state shown in Settings › Agents › Usage. */
export type BridgeState = 'notInstalled' | 'installed' | 'replaced' | 'unreadable';

export interface BridgeStatus {
  readonly state: BridgeState;
  /** Claude Code's settings file the bridge reads and (on request only) writes. */
  readonly configFile: string;
}

export type BridgeResult =
  | { readonly ok: true; readonly status: BridgeStatus }
  | { readonly ok: false; readonly reason: 'unreadable' | 'failed'; readonly status: BridgeStatus };
