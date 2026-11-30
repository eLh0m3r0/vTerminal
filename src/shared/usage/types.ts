import type { ClaudeLimits } from './limits';

/**
 * Usage of Claude Code and Codex, estimated from the files their CLIs write on this Mac. Only
 * numbers, timestamps, model names and limit types ever leave the parsers — never content.
 */

/** Token counts split the way both tools bill them. */
export interface TokenCounts {
  readonly input: number;
  readonly output: number;
  /** Prompt tokens served from the cache (Codex: cached input). */
  readonly cacheRead: number;
  /** Prompt tokens written to the cache (Claude Code only). */
  readonly cacheWrite: number;
}

export const ZERO_TOKENS: TokenCounts = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };

export function addTokens(a: TokenCounts, b: TokenCounts): TokenCounts {
  return {
    input: a.input + b.input,
    output: a.output + b.output,
    cacheRead: a.cacheRead + b.cacheRead,
    cacheWrite: a.cacheWrite + b.cacheWrite,
  };
}

export function totalTokens(counts: TokenCounts): number {
  return counts.input + counts.output + counts.cacheRead + counts.cacheWrite;
}

export interface ModelTokens {
  readonly model: string;
  readonly tokens: TokenCounts;
}

export interface TokenTotals {
  readonly tokens: TokenCounts;
  /** Largest first. */
  readonly models: readonly ModelTokens[];
}

/**
 * - `off`: switched off in Settings › Agents › Usage.
 * - `missing`: the tool's data folder does not exist (not installed / never used here).
 * - `loading`: the first read is still running.
 * - `unavailable`: files exist but their format is not understood — no numbers rather than wrong ones.
 * - `ok`: numbers below.
 */
export type UsageStatus = 'off' | 'missing' | 'loading' | 'unavailable' | 'ok';

export interface ClaudeBlock {
  /** Start of the 5-hour block (the first activity after ≥ 5 h idle, floored to the hour). */
  readonly start: number;
  readonly end: number;
  readonly lastActivity: number;
  readonly totals: TokenTotals;
}

export interface ClaudeUsage {
  readonly status: UsageStatus;
  /** The block that is still running now, or null. */
  readonly block: ClaudeBlock | null;
  readonly today: TokenTotals;
  readonly week: TokenTotals;
  /** A usage limit the logs say was hit and has not reset yet. */
  readonly limit: { readonly resetsAt: number; readonly type: string | null } | null;
  /** Some very large files were read only in their last part. */
  readonly partial: boolean;
  /** Subscription limits saved by the opt-in status line hook; null while none are known. */
  readonly limits: ClaudeLimits | null;
}

export interface CodexWindow {
  /** Percent of the window used; null once the window has reset (the new value is unknown). */
  readonly usedPercent: number | null;
  readonly windowMinutes: number;
  readonly resetsAt: number;
  readonly reset: boolean;
}

export interface CodexUsage {
  readonly status: UsageStatus;
  /** When Codex last reported its limits. */
  readonly asOf: number | null;
  readonly plan: string | null;
  /** The short window (5 h). */
  readonly primary: CodexWindow | null;
  /** The long window (weekly). */
  readonly secondary: CodexWindow | null;
  readonly today: TokenCounts;
}

export interface UsageSummary {
  readonly generatedAt: number;
  readonly claude: ClaudeUsage;
  readonly codex: CodexUsage;
}

export const HOUR_MS = 3_600_000;
export const BLOCK_MS = 5 * HOUR_MS;
export const DAY_MS = 24 * HOUR_MS;
/** How far back the readers look (the week plus a day of margin for time zones). */
export const LOOKBACK_MS = 8 * DAY_MS;

export function emptyTotals(): TokenTotals {
  return { tokens: ZERO_TOKENS, models: [] };
}

/** Start of the local day containing `time`. */
export function startOfDay(time: number): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Start of the local day `days` calendar days before the one containing `time` (DST-safe). */
export function startOfDaysAgo(time: number, days: number): number {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  date.setDate(date.getDate() - days);
  return date.getTime();
}
