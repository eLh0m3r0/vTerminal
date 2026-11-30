/** Turns parsed records into the summary the status bar shows (pure; `now` is passed in). */
import {
  activeBlock,
  blocksOf,
  dedupeEntries,
  type ClaudeEntry,
  type ClaudeLimitRecord,
} from './claude';
import type { ClaudeLimits } from './limits';
import { sessionTokensSince, windowAt, type CodexEvent } from './codex';
import {
  addTokens,
  startOfDay,
  startOfDaysAgo,
  totalTokens,
  ZERO_TOKENS,
  type ClaudeUsage,
  type CodexUsage,
  type TokenCounts,
  type TokenTotals,
} from './types';

export function totalsOf(entries: readonly ClaudeEntry[]): TokenTotals {
  let tokens: TokenCounts = ZERO_TOKENS;
  const byModel = new Map<string, TokenCounts>();
  for (const entry of entries) {
    tokens = addTokens(tokens, entry.tokens);
    byModel.set(entry.model, addTokens(byModel.get(entry.model) ?? ZERO_TOKENS, entry.tokens));
  }
  const models = [...byModel]
    .map(([model, counts]) => ({ model, tokens: counts }))
    .sort(
      (a, b) => totalTokens(b.tokens) - totalTokens(a.tokens) || a.model.localeCompare(b.model),
    );
  return { tokens, models };
}

export interface ClaudeInput {
  readonly entries: readonly ClaudeEntry[];
  readonly limits: readonly ClaudeLimitRecord[];
  /** Candidate lines whose shape was not understood. */
  readonly invalid: number;
  readonly partial: boolean;
  readonly rateLimits?: ClaudeLimits | null;
}

/**
 * More than a few lines not understood and nothing understood (or most lines not understood):
 * the format has changed — show "unavailable" rather than numbers that may be wrong.
 */
export function formatBroken(valid: number, invalid: number): boolean {
  if (invalid === 0) return false;
  if (valid === 0) return invalid >= 3;
  return invalid > valid;
}

export function summarizeClaude(input: ClaudeInput, now: number): ClaudeUsage {
  if (formatBroken(input.entries.length, input.invalid))
    return unavailableClaude('unavailable', input.rateLimits ?? null);
  const entries = dedupeEntries(input.entries.filter((entry) => entry.at <= now + 60_000));
  const block = activeBlock(blocksOf(entries), now);
  const today = startOfDay(now);
  const weekStart = startOfDaysAgo(now, 6);
  // The most recent limit record that has not reset yet.
  let latestLimit: ClaudeLimitRecord | null = null;
  for (const record of input.limits) {
    if (record.resetsAt <= now) continue;
    if (!latestLimit || record.at > latestLimit.at) latestLimit = record;
  }
  const limit = latestLimit ? { resetsAt: latestLimit.resetsAt, type: latestLimit.type } : null;
  return {
    status: 'ok',
    block: block
      ? {
          start: block.start,
          end: block.end,
          lastActivity: block.lastActivity,
          totals: totalsOf(block.entries),
        }
      : null,
    today: totalsOf(entries.filter((entry) => entry.at >= today)),
    week: totalsOf(entries.filter((entry) => entry.at >= weekStart)),
    limit,
    partial: input.partial,
    limits: input.rateLimits ?? null,
  };
}

export function unavailableClaude(
  status: ClaudeUsage['status'] = 'unavailable',
  limits: ClaudeLimits | null = null,
): ClaudeUsage {
  return {
    status,
    block: null,
    today: { tokens: ZERO_TOKENS, models: [] },
    week: { tokens: ZERO_TOKENS, models: [] },
    limit: null,
    partial: false,
    limits,
  };
}

export interface CodexInput {
  /** Events per session file, in file order. */
  readonly sessions: readonly (readonly CodexEvent[])[];
  /** Per session: its beginning was not read (the first read was capped). */
  readonly headMissing?: readonly boolean[];
  readonly invalid: number;
}

export function summarizeCodex(input: CodexInput, now: number): CodexUsage {
  const valid = input.sessions.reduce((sum, events) => sum + events.length, 0);
  if (formatBroken(valid, input.invalid)) return unavailableCodex();
  let latest: CodexEvent | null = null;
  let today: TokenCounts = ZERO_TOKENS;
  const since = startOfDay(now);
  for (const [index, events] of input.sessions.entries()) {
    today = addTokens(
      today,
      sessionTokensSince(events, since, input.headMissing?.[index] ?? false),
    );
    for (const event of events) {
      if ((event.primary || event.secondary) && (!latest || event.at > latest.at)) latest = event;
    }
  }
  return {
    status: 'ok',
    asOf: latest?.at ?? null,
    plan: latest?.plan ?? null,
    primary: windowAt(latest?.primary ?? null, now),
    secondary: windowAt(latest?.secondary ?? null, now),
    today,
  };
}

export function unavailableCodex(status: CodexUsage['status'] = 'unavailable'): CodexUsage {
  return { status, asOf: null, plan: null, primary: null, secondary: null, today: ZERO_TOKENS };
}
