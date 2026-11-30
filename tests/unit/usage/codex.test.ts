import { describe, expect, it } from 'vitest';
import { parseCodexLine, sessionTokensSince, type CodexEvent } from '@shared/usage/codex';
import { summarizeCodex } from '@shared/usage/aggregate';
import { codexLine, codexMessageLine } from './fixtures';

const at = (iso: string): number => Date.parse(iso);
const seconds = (iso: string): number => at(iso) / 1000;

function events(...lines: string[]): CodexEvent[] {
  return lines.map((line) => {
    const parsed = parseCodexLine(line);
    if (parsed === null || parsed === 'invalid') throw new Error('fixture did not parse');
    return parsed;
  });
}

describe('parseCodexLine', () => {
  it('reads token totals (cached apart from input) and both rate windows', () => {
    const parsed = parseCodexLine(
      codexLine({
        at: '2026-11-30T10:00:00Z',
        input: 1000,
        cached: 400,
        output: 50,
        primary: { used: 6, resetsAt: seconds('2026-11-30T14:00:00Z') },
        secondary: { used: 18.5, resetsAt: seconds('2026-12-04T00:00:00Z') },
      }),
    );
    expect(parsed).toEqual({
      at: at('2026-11-30T10:00:00Z'),
      total: { input: 600, output: 50, cacheRead: 400, cacheWrite: 0 },
      primary: { usedPercent: 6, windowMinutes: 300, resetsAt: at('2026-11-30T14:00:00Z') },
      secondary: { usedPercent: 18.5, windowMinutes: 10080, resetsAt: at('2026-12-04T00:00:00Z') },
      plan: 'plus',
    });
  });

  it('ignores other events and flags garbled or reshaped token_count lines', () => {
    expect(parseCodexLine(codexMessageLine('2026-11-30T10:00:00Z'))).toBeNull();
    expect(parseCodexLine('{"payload":{"type":"token_count"')).toBe('invalid');
    const reshaped = codexLine({
      at: '2026-11-30T10:00:00Z',
      primary: { used: 6, resetsAt: 1 },
    }).replace('"used_percent"', '"percent"');
    expect(parseCodexLine(reshaped)).toBe('invalid');
    const tooMuch = codexLine({ at: '2026-11-30T10:00:00Z', primary: { used: 140, resetsAt: 1 } });
    expect(parseCodexLine(tooMuch)).toBe('invalid');
    expect(parseCodexLine(codexLine({ at: 'soon' }))).toBe('invalid');
  });

  it('accepts events without rate limits or token info', () => {
    const line = JSON.stringify({
      timestamp: '2026-11-30T10:00:00Z',
      payload: { type: 'token_count', info: null, rate_limits: null },
    });
    expect(parseCodexLine(line)).toEqual({
      at: at('2026-11-30T10:00:00Z'),
      total: null,
      primary: null,
      secondary: null,
      plan: null,
    });
  });
});

describe('sessionTokensSince', () => {
  it('counts the growth of running totals since the cut-off', () => {
    const session = events(
      codexLine({ at: '2026-11-29T23:00:00Z', input: 1000, cached: 0, output: 100 }),
      codexLine({ at: '2026-11-30T01:00:00Z', input: 3000, cached: 500, output: 300 }),
    );
    expect(sessionTokensSince(session, at('2026-11-30T00:00:00Z'))).toEqual({
      input: 1500,
      output: 200,
      cacheRead: 500,
      cacheWrite: 0,
    });
    expect(sessionTokensSince(session, at('2026-11-30T02:00:00Z')).input).toBe(0);
  });

  it("with the file head unread, tokens before the first seen event are not today's", () => {
    const session = events(
      codexLine({ at: '2026-11-30T01:00:00Z', input: 90_000, cached: 0, output: 900 }),
      codexLine({ at: '2026-11-30T02:00:00Z', input: 91_000, cached: 0, output: 950 }),
    );
    const since = at('2026-11-30T00:00:00Z');
    expect(sessionTokensSince(session, since, true)).toMatchObject({ input: 1000, output: 50 });
    // A complete file started today: everything in it is today's.
    expect(sessionTokensSince(session, since).input).toBe(91_000);
  });
});

describe('summarizeCodex', () => {
  const now = at('2026-11-30T12:00:00Z');

  it('uses the most recent limits of any session and marks reset windows', () => {
    const older = events(
      codexLine({
        at: '2026-11-30T09:00:00Z',
        primary: { used: 50, resetsAt: seconds('2026-11-30T11:00:00Z') },
        secondary: { used: 30, resetsAt: seconds('2026-12-03T00:00:00Z') },
      }),
    );
    const newer = events(
      codexLine({
        at: '2026-11-30T10:00:00Z',
        primary: { used: 60, resetsAt: seconds('2026-11-30T11:00:00Z') },
        secondary: { used: 31, resetsAt: seconds('2026-12-03T00:00:00Z') },
      }),
    );
    const summary = summarizeCodex({ sessions: [newer, older], invalid: 0 }, now);
    expect(summary.asOf).toBe(at('2026-11-30T10:00:00Z'));
    // 11:00 has passed: the 5-hour window reset, its percentage is no longer known.
    expect(summary.primary).toMatchObject({ usedPercent: null, reset: true });
    expect(summary.secondary).toMatchObject({ usedPercent: 31, reset: false });
    expect(summary.plan).toBe('plus');
  });

  it('is unavailable when most lines are not understood, empty when there is nothing', () => {
    expect(summarizeCodex({ sessions: [], invalid: 4 }, now).status).toBe('unavailable');
    const empty = summarizeCodex({ sessions: [], invalid: 0 }, now);
    expect(empty).toMatchObject({ status: 'ok', primary: null, asOf: null });
  });
});
