/**
 * Claude Code writes one JSONL transcript per session under `~/.claude/projects/<project>/`.
 * Assistant records carry the API's token usage:
 *
 *   {"type":"assistant","timestamp":"2026-11-22T20:43:00.179Z","requestId":"req_…",
 *    "message":{"id":"msg_…","model":"claude-…","usage":{"input_tokens":2,"output_tokens":179,
 *    "cache_creation_input_tokens":17989,"cache_read_input_tokens":28950,…},"content":[…]}}
 *
 * The same message is written several times while it streams (same id + requestId, the last
 * one is complete). When a usage limit is hit, a record carries `quotaLimits` / `apiErrorParams
 * .rate_limit_info` with `resetsAt` (unix seconds) and `rateLimitType`. Nothing else of a line
 * is ever looked at — transcripts are private — and a line that does not have the expected
 * shape is counted as "not understood", never guessed at.
 */
import { BLOCK_MS, HOUR_MS, type TokenCounts } from './types';

export interface ClaudeEntry {
  readonly kind: 'usage';
  /** message.id + requestId: the streamed copies of one message share it. */
  readonly key: string | null;
  readonly at: number;
  readonly model: string;
  readonly tokens: TokenCounts;
}

export interface ClaudeLimitRecord {
  readonly kind: 'limit';
  readonly at: number;
  readonly resetsAt: number;
  readonly type: string | null;
}

/** A line worth parsing (cheap substring tests before JSON.parse on multi-megabyte lines). */
export function claudeLineCandidate(line: string): 'usage' | 'limit' | null {
  if (line.includes('"usage"') && line.includes('"assistant"')) return 'usage';
  if (line.includes('"quotaLimits"') || line.includes('"rate_limit_info"')) return 'limit';
  return null;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1e12
    ? Math.round(value)
    : null;
}

function optionalCount(value: unknown): number | null {
  return value === undefined || value === null ? 0 : count(value);
}

function time(value: unknown): number | null {
  if (typeof value !== 'string' || value.length > 40) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** Model ids are short identifiers; anything else is reported as unknown. */
export function cleanModel(value: unknown): string {
  return typeof value === 'string' && /^[\w.:@/-]{1,80}$/.test(value) ? value : 'unknown';
}

function cleanKey(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 ? value : null;
}

function limitType(value: unknown): string | null {
  return typeof value === 'string' && /^[\w-]{1,40}$/.test(value) ? value : null;
}

/**
 * The usage or limit facts of one line, `null` for a line that is not about usage at all, or
 * `'invalid'` for a candidate line whose shape is not understood (a format change).
 */
export function parseClaudeLine(line: string): ClaudeEntry | ClaudeLimitRecord | 'invalid' | null {
  const candidate = claudeLineCandidate(line);
  if (candidate === null) return null;
  let record: unknown;
  try {
    record = JSON.parse(line);
  } catch {
    return 'invalid';
  }
  if (!isObject(record)) return 'invalid';
  if (candidate === 'limit') {
    const at = time(record.timestamp);
    const quota = isObject(record.quotaLimits) ? record.quotaLimits : null;
    const params = isObject(record.apiErrorParams) ? record.apiErrorParams : null;
    const info = params && isObject(params.rate_limit_info) ? params.rate_limit_info : null;
    const source = quota ?? info;
    const resets = source ? count(source.resetsAt) : null;
    if (at === null || source === null || resets === null) {
      // The words appear in ordinary text too; only a structured record counts.
      return null;
    }
    return { kind: 'limit', at, resetsAt: resets * 1000, type: limitType(source.rateLimitType) };
  }
  if (record.type !== 'assistant') return null;
  const message = isObject(record.message) ? record.message : null;
  const usage = message && isObject(message.usage) ? message.usage : null;
  const at = time(record.timestamp);
  if (!message || !usage || at === null) return 'invalid';
  const input = count(usage.input_tokens);
  const output = count(usage.output_tokens);
  const cacheWrite = optionalCount(usage.cache_creation_input_tokens);
  const cacheRead = optionalCount(usage.cache_read_input_tokens);
  if (input === null || output === null || cacheWrite === null || cacheRead === null)
    return 'invalid';
  const id = cleanKey(message.id);
  const request = cleanKey(record.requestId);
  return {
    kind: 'usage',
    key: id !== null ? `${id}:${request ?? ''}` : null,
    at,
    model: cleanModel(message.model),
    tokens: { input, output, cacheRead, cacheWrite },
  };
}

/** Streamed copies of one message: the last one wins; entries without an id are all kept. */
export function dedupeEntries(entries: readonly ClaudeEntry[]): ClaudeEntry[] {
  const byKey = new Map<string, ClaudeEntry>();
  const loose: ClaudeEntry[] = [];
  for (const entry of entries) {
    if (entry.key === null) loose.push(entry);
    else byKey.set(entry.key, entry);
  }
  return [...byKey.values(), ...loose].sort((a, b) => a.at - b.at);
}

export interface Block {
  readonly start: number;
  readonly end: number;
  readonly lastActivity: number;
  readonly entries: readonly ClaudeEntry[];
}

/**
 * 5-hour blocks the way the community tools count them: a block starts at the first activity
 * after at least 5 hours without any (floored to the full hour) and lasts 5 hours; activity
 * after its end starts the next block. `entries` must be sorted by time.
 */
export function blocksOf(entries: readonly ClaudeEntry[]): Block[] {
  const blocks: Block[] = [];
  let current: { start: number; last: number; entries: ClaudeEntry[] } | null = null;
  for (const entry of entries) {
    if (
      current === null ||
      entry.at >= current.start + BLOCK_MS ||
      entry.at - current.last >= BLOCK_MS
    ) {
      if (current) blocks.push(close(current));
      current = { start: Math.floor(entry.at / HOUR_MS) * HOUR_MS, last: entry.at, entries: [] };
    }
    current.entries.push(entry);
    current.last = entry.at;
  }
  if (current) blocks.push(close(current));
  return blocks;
}

function close(block: { start: number; last: number; entries: ClaudeEntry[] }): Block {
  return {
    start: block.start,
    end: block.start + BLOCK_MS,
    lastActivity: block.last,
    entries: block.entries,
  };
}

/** The block still running at `now` (its 5 hours have not passed), or null. */
export function activeBlock(blocks: readonly Block[], now: number): Block | null {
  const last = blocks[blocks.length - 1];
  return last && now < last.end && now >= last.start ? last : null;
}
