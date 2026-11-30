import { describe, expect, it } from 'vitest';
import {
  activeBlock,
  blocksOf,
  dedupeEntries,
  parseClaudeLine,
  type ClaudeEntry,
} from '@shared/usage/claude';
import { summarizeClaude, formatBroken } from '@shared/usage/aggregate';
import { HOUR_MS } from '@shared/usage/types';
import { claudeApiLimitLine, claudeLimitLine, claudeLine, claudeUserLine } from './fixtures';

const at = (iso: string): number => Date.parse(iso);

function entry(iso: string, key: string | null = null, tokens = 100, model = 'm'): ClaudeEntry {
  return {
    kind: 'usage',
    key,
    at: at(iso),
    model,
    tokens: { input: tokens, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

describe('week window across the spring DST change', () => {
  it('covers seven calendar days, not 6 x 24 hours', () => {
    const before = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      // Mon 9 Mar 2026, 00:30 local: the clocks went forward on Sun 8 Mar.
      const now = at('2026-03-09T04:30:00Z');
      const summary = summarizeClaude(
        {
          entries: [
            entry('2026-03-02T17:00:00Z', 'a', 1), // Mon 2 Mar noon: eight days, out
            entry('2026-03-03T17:00:00Z', 'b', 10), // Tue 3 Mar noon: in
          ],
          limits: [],
          invalid: 0,
          partial: false,
        },
        now,
      );
      expect(summary.week.tokens.input).toBe(10);
    } finally {
      if (before === undefined) delete process.env.TZ;
      else process.env.TZ = before;
    }
  });
});

describe('parseClaudeLine', () => {
  it('reads only the numbers of an assistant record', () => {
    const parsed = parseClaudeLine(
      claudeLine({
        at: '2026-11-30T10:00:00.000Z',
        input: 1,
        output: 2,
        cacheRead: 3,
        cacheWrite: 4,
      }),
    );
    expect(parsed).toEqual({
      kind: 'usage',
      key: 'msg_synthetic_1:req_synthetic_1',
      at: at('2026-11-30T10:00:00.000Z'),
      model: 'claude-test-model',
      tokens: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
    });
    expect(JSON.stringify(parsed)).not.toContain('synthetic reply');
  });

  it('ignores lines that are not usage records, even if they mention the words', () => {
    expect(parseClaudeLine(claudeUserLine('2026-11-30T10:00:00Z'))).toBeNull();
    expect(parseClaudeLine('{"type":"summary","summary":"x"}')).toBeNull();
    expect(parseClaudeLine('')).toBeNull();
    expect(parseClaudeLine('{"text":"we discussed quotaLimits and rate_limit_info"}')).toBeNull();
  });

  it('reports garbled or reshaped candidate lines as invalid', () => {
    expect(parseClaudeLine('{"type":"assistant","message":{"usage":{"input_tokens":')).toBe(
      'invalid',
    );
    const missing = JSON.parse(claudeLine({ at: '2026-11-30T10:00:00Z' })) as {
      message: { usage: Record<string, unknown> };
    };
    delete missing.message.usage.output_tokens;
    expect(parseClaudeLine(JSON.stringify(missing))).toBe('invalid');
    const renamed = claudeLine({ at: '2026-11-30T10:00:00Z' }).replace('input_tokens', 'in_tok');
    expect(parseClaudeLine(renamed)).toBe('invalid');
    const negative = claudeLine({ at: '2026-11-30T10:00:00Z', input: -5 });
    expect(parseClaudeLine(negative)).toBe('invalid');
    const badTime = claudeLine({ at: 'yesterday' });
    expect(parseClaudeLine(badTime)).toBe('invalid');
  });

  it('treats missing cache fields as zero and odd model names as unknown', () => {
    const line = JSON.parse(claudeLine({ at: '2026-11-30T10:00:00Z', model: 'x y <z>' })) as {
      message: { usage: Record<string, unknown> };
    };
    delete line.message.usage.cache_creation_input_tokens;
    delete line.message.usage.cache_read_input_tokens;
    const parsed = parseClaudeLine(JSON.stringify(line));
    expect(parsed).toMatchObject({
      model: 'unknown',
      tokens: { input: 10, output: 20, cacheRead: 0, cacheWrite: 0 },
    });
  });

  it('reads limit records from both places', () => {
    expect(parseClaudeLine(claudeLimitLine('2026-11-30T10:00:00Z', 1_800_000_000))).toEqual({
      kind: 'limit',
      at: at('2026-11-30T10:00:00Z'),
      resetsAt: 1_800_000_000_000,
      type: 'five_hour',
    });
    expect(parseClaudeLine(claudeApiLimitLine('2026-11-30T10:00:00Z', 1_800_000_000))).toEqual({
      kind: 'limit',
      at: at('2026-11-30T10:00:00Z'),
      resetsAt: 1_800_000_000_000,
      type: 'seven_day',
    });
  });
});

describe('dedupeEntries', () => {
  it('keeps the last streamed copy of a message and every entry without an id', () => {
    const result = dedupeEntries([
      entry('2026-11-30T10:00:00Z', 'a', 1),
      entry('2026-11-30T10:00:01Z', 'a', 2),
      entry('2026-11-30T10:00:02Z', 'a', 3),
      entry('2026-11-30T10:00:03Z', 'a', 4),
      entry('2026-11-30T10:01:00Z', 'b', 10),
      entry('2026-11-30T10:02:00Z', null, 5),
      entry('2026-11-30T10:03:00Z', null, 5),
    ]);
    expect(result.map((e) => e.tokens.input)).toEqual([4, 10, 5, 5]);
  });
});

describe('5-hour blocks', () => {
  it('starts a block at the first activity floored to the hour and lasts five hours', () => {
    const blocks = blocksOf([
      entry('2026-11-30T08:42:00Z'),
      entry('2026-11-30T10:00:00Z'),
      entry('2026-11-30T12:59:59Z'),
      // Past 13:00: the next block, starting at 13:00.
      entry('2026-11-30T13:10:00Z'),
    ]);
    expect(blocks.map((b) => new Date(b.start).toISOString())).toEqual([
      '2026-11-30T08:00:00.000Z',
      '2026-11-30T13:00:00.000Z',
    ]);
    expect(blocks[0]?.entries).toHaveLength(3);
    expect(blocks[0]?.end).toBe((blocks[0]?.start ?? 0) + 5 * HOUR_MS);
  });

  it('starts a new block after five idle hours', () => {
    const blocks = blocksOf([entry('2026-11-30T01:30:00Z'), entry('2026-11-30T09:15:00Z')]);
    expect(blocks.map((b) => new Date(b.start).toISOString())).toEqual([
      '2026-11-30T01:00:00.000Z',
      '2026-11-30T09:00:00.000Z',
    ]);
  });

  it('has no active block once the last one has ended', () => {
    const blocks = blocksOf([entry('2026-11-30T08:10:00Z')]);
    expect(activeBlock(blocks, at('2026-11-30T12:59:00Z'))?.start).toBe(at('2026-11-30T08:00:00Z'));
    expect(activeBlock(blocks, at('2026-11-30T13:00:00Z'))).toBeNull();
    expect(activeBlock([], at('2026-11-30T13:00:00Z'))).toBeNull();
  });
});

describe('summarizeClaude', () => {
  const now = at('2026-11-30T12:00:00Z');

  it('splits block, today and week per model', () => {
    const entries = [
      entry('2026-11-20T12:00:00Z', 'old', 1000, 'm1'), // outside the week
      entry('2026-11-26T12:00:00Z', 'w', 100, 'm1'),
      entry('2026-11-30T10:30:00Z', 'x', 10, 'm2'),
      entry('2026-11-30T11:00:00Z', 'y', 20, 'm1'),
      entry('2026-11-30T11:00:01Z', 'y', 30, 'm1'), // streamed copy of y
    ];
    const summary = summarizeClaude({ entries, limits: [], invalid: 0, partial: false }, now);
    expect(summary.status).toBe('ok');
    expect(summary.block?.start).toBe(at('2026-11-30T10:00:00Z'));
    expect(summary.block?.totals.tokens.input).toBe(40);
    expect(summary.block?.totals.models.map((m) => m.model)).toEqual(['m1', 'm2']);
    expect(summary.week.tokens.input).toBe(140);
  });

  it('shows a limit only while it has not reset', () => {
    const limits = [
      { kind: 'limit', at: now - HOUR_MS, resetsAt: now + HOUR_MS, type: 'five_hour' },
      { kind: 'limit', at: now - 2 * HOUR_MS, resetsAt: now - 1, type: 'five_hour' },
    ] as const;
    expect(summarizeClaude({ entries: [], limits, invalid: 0, partial: false }, now).limit).toEqual(
      { resetsAt: now + HOUR_MS, type: 'five_hour' },
    );
    expect(
      summarizeClaude({ entries: [], limits: [limits[1]], invalid: 0, partial: false }, now).limit,
    ).toBeNull();
  });

  it('says unavailable instead of guessing when the format changed', () => {
    expect(formatBroken(0, 0)).toBe(false);
    expect(formatBroken(10, 1)).toBe(false);
    expect(formatBroken(0, 5)).toBe(true);
    expect(formatBroken(2, 5)).toBe(true);
    const summary = summarizeClaude({ entries: [], limits: [], invalid: 7, partial: false }, now);
    expect(summary.status).toBe('unavailable');
    expect(summary.block).toBeNull();
  });
});
