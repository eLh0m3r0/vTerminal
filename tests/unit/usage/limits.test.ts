import { describe, expect, it } from 'vitest';
import '@shared/i18n/all';
import { createTranslator } from '@shared/i18n';
import {
  currentWindows,
  LIMITS_MAX_AGE_MS,
  limitName,
  limitsAt,
  mergeClaudeLimits,
  parseClaudeLimits,
  parseResetTime,
} from '@shared/usage/limits';
import { summarizeClaude, unavailableClaude } from '@shared/usage/aggregate';
import type { UsageSummary } from '@shared/usage/types';
import { itemText, toolItems, usageLevel } from '../../../src/renderer/features/usage/format';
import { summarizeCodex } from '@shared/usage/aggregate';

const NOW = Date.parse('2026-11-30T12:00:00Z');
const sec = (ms: number): number => Math.round(ms / 1000);
const file = (rate: unknown, capturedAt = NOW - 60_000): string =>
  JSON.stringify({ captured_at: sec(capturedAt), rate_limits: rate });

describe('parseClaudeLimits', () => {
  const rate = {
    five_hour: { used_percentage: 23.5, resets_at: sec(NOW + 3_600_000) },
    seven_day: { used_percentage: 41, resets_at: sec(NOW + 86_400_000) },
  };

  it('reads the documented windows in order', () => {
    const limits = parseClaudeLimits(file(rate), NOW);
    expect(limits?.stale).toBe(false);
    expect(limits?.windows.map((w) => [w.kind, w.usedPercent, w.stale])).toEqual([
      ['fiveHour', 23.5, false],
      ['sevenDay', 41, false],
    ]);
    expect(limits?.asOf).toBe(sec(NOW - 60_000) * 1000);
  });

  it('keeps unknown (model-specific) windows with a label derived from the key', () => {
    const limits = parseClaudeLimits(
      file({ ...rate, seven_day_opus: { used_percentage: 7, resets_at: sec(NOW + 1e6) } }),
      NOW,
    );
    const opus = limits?.windows.find((w) => w.key === 'seven_day_opus');
    expect(opus).toMatchObject({ kind: 'other', name: 'Opus', usedPercent: 7 });
    expect(limitName('fable-weekly')).toBe('Fable weekly');
    expect(limitName('seven_day_sonnet')).toBe('Sonnet');
  });

  it('drops invalid windows and rejects files without a valid one', () => {
    const limits = parseClaudeLimits(
      file({
        ...rate,
        a: { used_percentage: 101 },
        b: { used_percentage: -1 },
        c: { used_percentage: '5' },
        d: 'x',
        'bad key!': { used_percentage: 5 },
        e: { used_percentage: Number.NaN },
      }),
      NOW,
    );
    expect(limits?.windows.map((w) => w.key)).toEqual(['five_hour', 'seven_day']);
    expect(parseClaudeLimits(file({ a: { used_percentage: 200 } }), NOW)).toBeNull();
    expect(parseClaudeLimits(file({}), NOW)).toBeNull();
    expect(parseClaudeLimits(file([]), NOW)).toBeNull();
    expect(parseClaudeLimits('not json', NOW)).toBeNull();
    expect(parseClaudeLimits('[]', NOW)).toBeNull();
    expect(parseClaudeLimits('x'.repeat(70_000), NOW)).toBeNull();
  });

  it('accepts a window without resets_at and ISO reset times', () => {
    const limits = parseClaudeLimits(
      file({
        five_hour: { used_percentage: 1 },
        seven_day: { used_percentage: 2, resets_at: new Date(NOW + 1e6).toISOString() },
      }),
      NOW,
    );
    expect(limits?.windows[0]?.resetsAt).toBeNull();
    expect(limits?.windows[1]?.resetsAt).toBe(Math.round(NOW + 1e6));
    expect(parseResetTime(5)).toBeNull();
    expect(parseResetTime('garbage')).toBeNull();
  });

  it('clock edges: a capture time in the future is rejected beyond slack', () => {
    expect(parseClaudeLimits(file(rate, NOW + 60_000), NOW)).not.toBeNull();
    expect(parseClaudeLimits(file(rate, NOW + 3_600_000), NOW)).toBeNull();
    expect(parseClaudeLimits(JSON.stringify({ rate_limits: rate }), NOW)).toBeNull();
  });

  it('stale: older than 6 h, or a window past its reset', () => {
    const old = parseClaudeLimits(file(rate, NOW - LIMITS_MAX_AGE_MS - 1000), NOW);
    expect(old?.stale).toBe(true);
    expect(currentWindows(old)).toEqual([]);
    const edge = parseClaudeLimits(file(rate, NOW - LIMITS_MAX_AGE_MS), NOW);
    expect(edge?.stale).toBe(false);
    const reset = parseClaudeLimits(
      file({
        five_hour: { used_percentage: 90, resets_at: sec(NOW) },
        seven_day: { used_percentage: 10, resets_at: sec(NOW + 1e6) },
      }),
      NOW,
    );
    expect(reset?.windows.map((w) => w.stale)).toEqual([true, false]);
    expect(currentWindows(reset).map((w) => w.kind)).toEqual(['sevenDay']);
    // Later: the clock moves past the 5-hour mark of a fresh file.
    const later = limitsAt(parseClaudeLimits(file(rate), NOW), NOW + 2 * 3_600_000);
    expect(later?.windows.map((w) => w.stale)).toEqual([true, false]);
    expect(limitsAt(null, NOW)).toBeNull();
  });
});

describe('summaries carry the limits', () => {
  it('summarizeClaude and unavailableClaude keep them', () => {
    const limits = parseClaudeLimits(
      file({ five_hour: { used_percentage: 5, resets_at: sec(NOW + 1e6) } }),
      NOW,
    );
    const usage = summarizeClaude(
      { entries: [], limits: [], invalid: 0, partial: false, rateLimits: limits },
      NOW,
    );
    expect(usage.limits).toBe(limits);
    expect(unavailableClaude('missing').limits).toBeNull();
    expect(unavailableClaude('unavailable', limits).limits).toBe(limits);
  });
});

describe('status bar text', () => {
  const summaryWith = (limits: ReturnType<typeof parseClaudeLimits>): UsageSummary => ({
    generatedAt: NOW,
    claude: summarizeClaude(
      { entries: [], limits: [], invalid: 0, partial: false, rateLimits: limits },
      NOW,
    ),
    codex: {
      ...summarizeCodex({ sessions: [[]], invalid: 0 }, NOW),
      primary: { usedPercent: 42, windowMinutes: 300, resetsAt: NOW + 1e6, reset: false },
      secondary: { usedPercent: 18, windowMinutes: 10_080, resetsAt: NOW + 1e8, reset: false },
    },
  });
  const limits = parseClaudeLimits(
    file({
      five_hour: { used_percentage: 42, resets_at: sec(NOW + 1e6) },
      seven_day: { used_percentage: 18, resets_at: sec(NOW + 1e8) },
    }),
    NOW,
  );
  const both = { claude: 'percent', codex: 'percent' } as const;
  const text = (locale: 'en' | 'cs', summary: UsageSummary, display = both): string[] => {
    const { t } = createTranslator(locale);
    return toolItems(summary, display, locale, t).map((item) => itemText(item, t));
  };

  it('en: percentages for both tools', () => {
    expect(text('en', summaryWith(limits))).toEqual([
      'Claude Code 5h 42% · week 18%',
      'Codex 5h 42% · week 18%',
    ]);
  });

  it('cs: Czech week word and percent spacing', () => {
    const [claude] = text('cs', summaryWith(limits));
    expect(claude).toMatch(/^Claude Code 5h 42\s%\s·\stýden 18\s%$/);
  });

  it('falls back to tokens when Claude has no current percentages', () => {
    const [claude] = toolItems(summaryWith(null), both, 'en', createTranslator('en').t);
    expect(claude).toMatchObject({ tool: 'claude', mode: 'tokens', fallback: true });
    const stale = parseClaudeLimits(
      file({ five_hour: { used_percentage: 5 } }, NOW - 7 * 3_600_000),
      NOW,
    );
    expect(toolItems(summaryWith(stale), both, 'en', createTranslator('en').t)[0]?.fallback).toBe(
      true,
    );
  });

  it('per-tool display: tokens and hidden', () => {
    const summary = summaryWith(limits);
    const { t } = createTranslator('en');
    expect(
      toolItems(summary, { claude: 'hidden', codex: 'tokens' }, 'en', t).map((i) => [
        i.tool,
        i.mode,
      ]),
    ).toEqual([['codex', 'tokens']]);
    expect(toolItems(null, both, 'en', t)).toEqual([]);
  });

  it('warning levels from 80 and 95 percent', () => {
    expect([79, 80, 94.9, 95, 100].map(usageLevel)).toEqual([
      'normal',
      'warn',
      'warn',
      'critical',
      'critical',
    ]);
  });
});

describe('mergeClaudeLimits', () => {
  const win = (used: number, resetsInMs: number) => ({
    used_percentage: used,
    resets_at: sec(NOW + resetsInMs),
  });

  it("an idle session's older, lower percentage with a newer capture time does not win", () => {
    const busy = file({ five_hour: win(39, 3_600_000) }, NOW - 120_000);
    const idle = file({ five_hour: win(26, 3_600_000) }, NOW - 5_000);
    for (const texts of [
      [busy, idle],
      [idle, busy],
    ]) {
      const merged = mergeClaudeLimits(texts, NOW);
      expect(merged?.windows.map((w) => [w.key, w.usedPercent])).toEqual([['five_hour', 39]]);
    }
  });

  it('drops expired windows; a later reset wins over a higher percentage of the old window', () => {
    const old = file({ five_hour: win(95, -60_000), seven_day: win(10, 86_400_000) });
    const fresh = file({ five_hour: win(3, 4_000_000) });
    const merged = mergeClaudeLimits([old, fresh], NOW);
    expect(merged?.windows.map((w) => [w.key, w.usedPercent])).toEqual([
      ['five_hour', 3],
      ['seven_day', 10],
    ]);
    expect(mergeClaudeLimits([old], NOW)?.windows.map((w) => w.key)).toEqual(['seven_day']);
    expect(mergeClaudeLimits([file({ five_hour: win(95, -60_000) })], NOW)).toBeNull();
  });

  it('merges per window across sessions and reports the latest capture of the winners', () => {
    const a = file({ five_hour: win(50, 3_600_000) }, NOW - 600_000);
    const b = file({ five_hour: win(20, 3_600_000), seven_day: win(70, 86_400_000) }, NOW - 30_000);
    const merged = mergeClaudeLimits([a, b], NOW);
    expect(merged?.windows.map((w) => [w.key, w.usedPercent])).toEqual([
      ['five_hour', 50],
      ['seven_day', 70],
    ]);
    expect(merged?.asOf).toBe(sec(NOW - 30_000) * 1000);
    expect(merged?.stale).toBe(false);
  });

  it('ignores invalid entries, windows without resets_at and gives null when nothing is left', () => {
    expect(
      mergeClaudeLimits(['garbage', '[]', file({ a: { used_percentage: 200 } })], NOW),
    ).toBeNull();
    expect(mergeClaudeLimits([file({ five_hour: { used_percentage: 5 } })], NOW)).toBeNull();
    expect(mergeClaudeLimits([], NOW)).toBeNull();
  });

  it('is stale when every report is old', () => {
    const merged = mergeClaudeLimits(
      [file({ five_hour: win(5, 3_600_000) }, NOW - 7 * 3_600_000)],
      NOW,
    );
    expect(merged?.stale).toBe(true);
  });
});
