/**
 * Codex writes one JSONL "rollout" per session under `~/.codex/sessions/YYYY/MM/DD/`. After each
 * turn it records a `token_count` event:
 *
 *   {"timestamp":"…","type":"event_msg","payload":{"type":"token_count",
 *    "info":{"total_token_usage":{"input_tokens":…,"cached_input_tokens":…,"output_tokens":…,
 *    "reasoning_output_tokens":…,"total_tokens":…},"last_token_usage":{…}},
 *    "rate_limits":{"primary":{"used_percent":6.0,"window_minutes":300,"resets_at":1795670317},
 *    "secondary":{…,"window_minutes":10080,…},"plan_type":"plus"}}}
 *
 * The rate limits are the service's own numbers (percent of the window used), so they are
 * shown as such; tokens are summed from the running totals. Nothing else is read.
 */
import { startOfDay, ZERO_TOKENS, type CodexWindow, type TokenCounts } from './types';

export interface CodexWindowRecord {
  readonly usedPercent: number;
  readonly windowMinutes: number;
  readonly resetsAt: number;
}

export interface CodexEvent {
  readonly at: number;
  /** Running totals of the session (input includes the cached part). */
  readonly total: TokenCounts | null;
  readonly primary: CodexWindowRecord | null;
  readonly secondary: CodexWindowRecord | null;
  readonly plan: string | null;
}

export function codexLineCandidate(line: string): boolean {
  return line.includes('"token_count"');
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e13
    ? Math.round(value)
    : null;
}

function windowOf(value: unknown): CodexWindowRecord | null | 'invalid' {
  if (value === null || value === undefined) return null;
  if (!isObject(value)) return 'invalid';
  const used = value.used_percent;
  const minutes = value.window_minutes;
  const resets = value.resets_at;
  if (
    typeof used !== 'number' ||
    !Number.isFinite(used) ||
    used < 0 ||
    used > 100 ||
    typeof minutes !== 'number' ||
    !Number.isInteger(minutes) ||
    minutes <= 0 ||
    typeof resets !== 'number' ||
    !Number.isFinite(resets) ||
    resets <= 0
  )
    return 'invalid';
  return { usedPercent: used, windowMinutes: minutes, resetsAt: resets * 1000 };
}

function totalsOf(value: unknown): TokenCounts | null | 'invalid' {
  if (value === null || value === undefined) return null;
  if (!isObject(value)) return 'invalid';
  const input = count(value.input_tokens);
  const cached = value.cached_input_tokens === undefined ? 0 : count(value.cached_input_tokens);
  const output = count(value.output_tokens);
  if (input === null || cached === null || output === null) return 'invalid';
  // Codex counts cached tokens inside input_tokens; keep the two apart.
  return {
    input: Math.max(0, input - cached),
    output,
    cacheRead: cached,
    cacheWrite: 0,
  };
}

/** A token_count event, `null` for any other line, `'invalid'` for an unexpected shape. */
export function parseCodexLine(line: string): CodexEvent | 'invalid' | null {
  if (!codexLineCandidate(line)) return null;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return 'invalid';
  }
  if (!isObject(record) || !isObject(record.payload)) return null;
  const payload = record.payload;
  if (payload.type !== 'token_count') return null;
  const at = typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : Number.NaN;
  if (!Number.isFinite(at)) return 'invalid';
  const info = isObject(payload.info) ? payload.info : null;
  const total = info ? totalsOf(info.total_token_usage) : null;
  const limits = isObject(payload.rate_limits) ? payload.rate_limits : null;
  const primary = limits ? windowOf(limits.primary) : null;
  const secondary = limits ? windowOf(limits.secondary) : null;
  if (total === 'invalid' || primary === 'invalid' || secondary === 'invalid') return 'invalid';
  const plan =
    limits && typeof limits.plan_type === 'string' && /^[\w-]{1,30}$/.test(limits.plan_type)
      ? limits.plan_type
      : null;
  return { at, total, primary, secondary, plan };
}

/** The window as of `now`: once it has reset, its old percentage no longer applies. */
export function windowAt(record: CodexWindowRecord | null, now: number): CodexWindow | null {
  if (!record) return null;
  const reset = record.resetsAt <= now;
  return {
    usedPercent: reset ? null : record.usedPercent,
    windowMinutes: record.windowMinutes,
    resetsAt: record.resetsAt,
    reset,
  };
}

/**
 * Tokens one session used since `since`: the growth of its running totals (the last total
 * before `since` is the baseline). `events` must be the session's events in file order.
 * With `headMissing` (the file's beginning was not read) and no event before `since`, the first
 * event is the baseline: its running total includes earlier, unseen tokens that are not today's.
 */
export function sessionTokensSince(
  events: readonly CodexEvent[],
  since: number,
  headMissing = false,
): TokenCounts {
  let baseline: TokenCounts | null = null;
  let latest: TokenCounts | null = null;
  for (const event of events) {
    if (!event.total) continue;
    if (event.at < since) baseline = event.total;
    else latest = event.total;
  }
  if (!latest) return ZERO_TOKENS;
  if (!baseline && headMissing) baseline = events.find((event) => event.total)?.total ?? null;
  const base = baseline ?? ZERO_TOKENS;
  return {
    input: Math.max(0, latest.input - base.input),
    output: Math.max(0, latest.output - base.output),
    cacheRead: Math.max(0, latest.cacheRead - base.cacheRead),
    cacheWrite: 0,
  };
}

export function todayStart(now: number): number {
  return startOfDay(now);
}
