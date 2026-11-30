import { appendFile, mkdir, mkdtemp, rm, truncate, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageService, usageFolders, type UsageSettings } from '../../../src/main/services/usage';
import { readNewLines } from '../../../src/main/services/usage/tail';
import type { UsageSummary } from '@shared/usage/types';
import { claudeLine, codexLine } from './fixtures';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const NOW = Date.parse('2026-11-30T12:00:00Z');
const iso = (offsetMinutes: number): string => new Date(NOW + offsetMinutes * 60_000).toISOString();

let root: string;
let claudeDir: string;
let codexDir: string;
let settings: UsageSettings;
let emitted: UsageSummary[];

function service(extra: { maxInitialBytes?: number } = {}): UsageService {
  return new UsageService({
    claudeDir,
    codexDir,
    settings: () => settings,
    emit: (summary) => emitted.push(summary),
    logger,
    now: () => NOW,
    debounceMs: 0,
    ...extra,
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vterm-usage-'));
  claudeDir = join(root, 'claude', 'projects');
  codexDir = join(root, 'codex', 'sessions');
  settings = { enabled: true, claude: true, codex: true };
  emitted = [];
});

afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('usageFolders', () => {
  it('honours CLAUDE_CONFIG_DIR and CODEX_HOME, falls back to the home folder', () => {
    expect(usageFolders({}, '/Users/x')).toEqual({
      claudeConfigDir: '/Users/x/.claude',
      claudeDir: '/Users/x/.claude/projects',
      codexDir: '/Users/x/.codex/sessions',
    });
    expect(usageFolders({ CLAUDE_CONFIG_DIR: '/c', CODEX_HOME: '/d' }, '/Users/x')).toEqual({
      claudeConfigDir: '/c',
      claudeDir: '/c/projects',
      codexDir: '/d/sessions',
    });
    expect(usageFolders({ CLAUDE_CONFIG_DIR: 'relative' }, '/Users/x').claudeDir).toBe(
      '/Users/x/.claude/projects',
    );
  });
});

describe('UsageService', () => {
  it('reports missing folders, and off when switched off', async () => {
    const usage = service();
    let summary = await usage.refresh();
    expect(summary.claude.status).toBe('missing');
    expect(summary.codex.status).toBe('missing');
    settings = { enabled: true, claude: false, codex: true };
    summary = await usage.refresh();
    expect(summary.claude.status).toBe('off');
    settings = { enabled: false, claude: true, codex: true };
    summary = await usage.refresh();
    expect(summary.codex.status).toBe('off');
  });

  it('reads incrementally: appended lines only, streamed copies counted once', async () => {
    const project = join(claudeDir, '-Users-someone-project');
    await mkdir(project, { recursive: true });
    const file = join(project, 'session.jsonl');
    await writeFile(
      file,
      [
        claudeLine({ at: iso(-60), id: 'm1', input: 100 }),
        claudeLine({ at: iso(-60), id: 'm1', input: 100 }),
        '{"type":"user","garbled',
        claudeLine({ at: iso(-30), id: 'm2', input: 5 }),
      ].join('\n') + '\n',
    );
    const usage = service();
    let summary = await usage.refresh();
    expect(summary.claude.status).toBe('ok');
    expect(summary.claude.block?.totals.tokens.input).toBe(105);
    // Half-written line: not read until complete.
    await appendFile(file, claudeLine({ at: iso(-10), id: 'm3', input: 1000 }).slice(0, 40));
    summary = await usage.refresh();
    expect(summary.claude.block?.totals.tokens.input).toBe(105);
    await appendFile(file, claudeLine({ at: iso(-10), id: 'm3', input: 1000 }).slice(40) + '\n');
    summary = await usage.refresh();
    expect(summary.claude.block?.totals.tokens.input).toBe(1105);
    expect(summary.claude.today.models[0]?.model).toBe('claude-test-model');
  });

  it('starts over when a file is replaced by a shorter one', async () => {
    await mkdir(claudeDir, { recursive: true });
    const file = join(claudeDir, 'a.jsonl');
    await writeFile(file, claudeLine({ at: iso(-5), id: 'm1', input: 50 }) + '\n');
    const usage = service();
    expect((await usage.refresh()).claude.today.tokens.input).toBe(50);
    await truncate(file, 0);
    await writeFile(file, claudeLine({ at: iso(-4), id: 'm9', input: 7 }) + '\n');
    // Re-read from the start in the same scan, not one scan later.
    expect((await usage.refresh()).claude.today.tokens.input).toBe(7);
  });

  it('picks up a folder that is created after the item first showed', async () => {
    const usage = service();
    usage.setVisible(true);
    await vi.waitFor(() => {
      expect(emitted.at(-1)?.claude.status).toBe('missing');
    });
    expect(usage.watching).toBeGreaterThan(0); // the nearest existing parent
    await mkdir(claudeDir, { recursive: true });
    await writeFile(
      join(claudeDir, 'late.jsonl'),
      claudeLine({ at: iso(-1), id: 'late', input: 4 }) + '\n',
    );
    await vi.waitFor(
      () => {
        expect(emitted.at(-1)?.claude.today.tokens.input).toBe(4);
      },
      { timeout: 6000 },
    );
    usage.dispose();
  });

  it('does not publish a scan that finished after the item was hidden, and drops its data', async () => {
    await mkdir(claudeDir, { recursive: true });
    await writeFile(
      join(claudeDir, 'a.jsonl'),
      claudeLine({ at: iso(-5), id: 'm1', input: 5 }) + '\n',
    );
    const usage = service();
    usage.setVisible(true);
    const running = usage.refresh();
    usage.setVisible(false); // while the scan is running
    await running;
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(emitted).toHaveLength(0);
    expect(usage.summary()).toBeNull();
    expect((usage as unknown as { claudeFiles: Map<string, unknown> }).claudeFiles.size).toBe(0);
  });

  it('skips files not modified in the last 8 days and caps the first read', async () => {
    await mkdir(claudeDir, { recursive: true });
    const old = join(claudeDir, 'old.jsonl');
    await writeFile(old, claudeLine({ at: iso(-60), id: 'old', input: 999 }) + '\n');
    const tenDaysAgo = (NOW - 10 * 86_400_000) / 1000;
    await utimes(old, tenDaysAgo, tenDaysAgo);
    const big = join(claudeDir, 'big.jsonl');
    const lines = Array.from({ length: 50 }, (_, i) =>
      claudeLine({ at: iso(-50 + i), id: `b${i}`, input: 1 }),
    );
    await writeFile(big, lines.join('\n') + '\n');
    const usage = service({ maxInitialBytes: 5 * (lines[0]?.length ?? 0) });
    const summary = await usage.refresh();
    // Only the tail: at most 5 lines (the cut first one skipped), never the old file.
    expect(summary.claude.today.tokens.input).toBeGreaterThan(0);
    expect(summary.claude.today.tokens.input).toBeLessThanOrEqual(5);
    expect(summary.claude.partial).toBe(true);
  });

  it('is unavailable when the format changed instead of showing wrong numbers', async () => {
    await mkdir(claudeDir, { recursive: true });
    const reshaped = (i: number) =>
      claudeLine({ at: iso(-i), id: `r${i}` }).replace('"input_tokens"', '"tokensIn"');
    await writeFile(join(claudeDir, 'x.jsonl'), [1, 2, 3, 4].map(reshaped).join('\n') + '\n');
    expect((await service().refresh()).claude.status).toBe('unavailable');
  });

  it('reads Codex limits and tokens from rollout files', async () => {
    const day = join(codexDir, '2026', '11', '30');
    await mkdir(day, { recursive: true });
    await writeFile(
      join(day, 'rollout-2026-11-30T10-00-00-synthetic.jsonl'),
      [
        '{"timestamp":"x","type":"session_meta","payload":{"id":"s"}}',
        codexLine({
          at: iso(-20),
          input: 2000,
          cached: 500,
          output: 300,
          primary: { used: 42, resetsAt: (NOW + 3_600_000) / 1000 },
          secondary: { used: 12, resetsAt: (NOW + 86_400_000) / 1000 },
        }),
      ].join('\n') + '\n',
    );
    await writeFile(join(day, 'notes.jsonl'), codexLine({ at: iso(-1), input: 99999 }) + '\n');
    const summary = (await service().refresh()).codex;
    expect(summary.status).toBe('ok');
    expect(summary.primary).toMatchObject({ usedPercent: 42, windowMinutes: 300, reset: false });
    expect(summary.secondary?.usedPercent).toBe(12);
    expect(summary.today).toEqual({ input: 1500, output: 300, cacheRead: 500, cacheWrite: 0 });
  });

  it('watches only while visible and refreshes on changes', async () => {
    await mkdir(claudeDir, { recursive: true });
    await mkdir(codexDir, { recursive: true });
    const usage = service();
    expect(usage.watching).toBe(0);
    usage.setVisible(true);
    expect(usage.watching).toBe(2);
    await vi.waitFor(() => {
      expect(emitted.length).toBeGreaterThan(0);
    });
    const before = emitted.length;
    await writeFile(
      join(claudeDir, 'n.jsonl'),
      claudeLine({ at: iso(-1), id: 'n', input: 3 }) + '\n',
    );
    await vi.waitFor(
      () => {
        expect(emitted.length).toBeGreaterThan(before);
        expect(emitted.at(-1)?.claude.today.tokens.input).toBe(3);
      },
      { timeout: 4000 },
    );
    usage.setVisible(false);
    expect(usage.watching).toBe(0);
    usage.dispose();
  });
});

describe('readNewLines', () => {
  it('skips over-long lines and hands out the rest', async () => {
    const file = join(root, 'long.jsonl');
    await mkdir(root, { recursive: true });
    await writeFile(file, `short-1\n${'x'.repeat(5000)}\nshort-2\n`);
    const lines: string[] = [];
    const result = await readNewLines(
      file,
      null,
      { maxInitialBytes: 1 << 20, maxLineBytes: 100, chunkBytes: 64 },
      (line) => lines.push(line.toString()),
    );
    expect(lines).toEqual(['short-1', 'short-2']);
    expect(result.cursor.offset).toBe(8 + 5001 + 8);
  });
});
