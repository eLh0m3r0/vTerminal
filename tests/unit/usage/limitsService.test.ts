import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UsageService } from '../../../src/main/services/usage';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const NOW = Date.parse('2026-11-30T12:00:00Z');

let root: string;
let limitsFile: string;
const limitsText = (capturedAt: number): string =>
  JSON.stringify({
    captured_at: Math.round(capturedAt / 1000),
    rate_limits: {
      five_hour: { used_percentage: 42, resets_at: Math.round((NOW + 3_600_000) / 1000) },
      seven_day_opus: { used_percentage: 9, resets_at: Math.round((NOW + 9e7) / 1000) },
    },
  });

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vt-limits-'));
  limitsFile = join(root, 'usage', 'claude-limits.json');
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

function service(): UsageService {
  return new UsageService({
    claudeDir: join(root, 'claude', 'projects'),
    codexDir: join(root, 'codex', 'sessions'),
    limitsFile,
    settings: () => ({ enabled: true, claude: true, codex: true }),
    emit: () => undefined,
    logger,
    now: () => NOW,
    debounceMs: 0,
  });
}

describe('UsageService: Claude limits file', () => {
  it('reads the hook file even before any log exists, and marks old data stale', async () => {
    await mkdir(join(root, 'usage'), { recursive: true });
    await writeFile(limitsFile, limitsText(NOW - 60_000));
    const usage = service();
    let summary = await usage.refresh();
    expect(summary.claude.status).toBe('ok');
    expect(summary.claude.limits?.stale).toBe(false);
    expect(summary.claude.limits?.windows.map((w) => [w.key, w.usedPercent])).toEqual([
      ['five_hour', 42],
      ['seven_day_opus', 9],
    ]);
    await writeFile(limitsFile, limitsText(NOW - 7 * 3_600_000));
    await utimes(limitsFile, new Date(NOW), new Date(NOW + 5000));
    summary = await usage.refresh();
    expect(summary.claude.limits?.stale).toBe(true);
    await writeFile(limitsFile, 'garbage');
    await utimes(limitsFile, new Date(NOW), new Date(NOW + 9000));
    summary = await usage.refresh();
    expect(summary.claude.limits).toBeNull();
    usage.dispose();
  });

  it('without the file there are no limits and the old statuses', async () => {
    const usage = service();
    const summary = await usage.refresh();
    expect(summary.claude).toMatchObject({ status: 'missing', limits: null });
    usage.dispose();
  });

  describe('per-session files', () => {
    const sec = (ms: number): number => Math.round(ms / 1000);
    const session = async (
      id: string,
      rate: Record<string, { used_percentage: number; resets_at: number }>,
      capturedAt: number,
    ): Promise<string> => {
      const dir = join(root, 'usage', 'claude-limits');
      await mkdir(dir, { recursive: true });
      const path = join(dir, `${id}.json`);
      await writeFile(path, JSON.stringify({ captured_at: sec(capturedAt), rate_limits: rate }));
      return path;
    };
    const five = (used: number, resetsIn = 3_600_000) => ({
      five_hour: { used_percentage: used, resets_at: sec(NOW + resetsIn) },
    });
    const view = async (): Promise<unknown> => {
      const usage = service();
      const summary = await usage.refresh();
      usage.dispose();
      return summary.claude.limits?.windows.map((w) => [w.key, w.usedPercent]) ?? null;
    };

    it('an idle session with a lower percentage and a newer capture does not win', async () => {
      await session('busy', five(39), NOW - 120_000);
      await session('idle', five(26), NOW - 3000);
      expect(await view()).toEqual([['five_hour', 39]]);
    });

    it('mixes windows from different sessions and the legacy file', async () => {
      await session('a', five(30), NOW - 5000);
      await session(
        'b',
        { seven_day: { used_percentage: 60, resets_at: sec(NOW + 9e7) } },
        NOW - 9000,
      );
      await mkdir(join(root, 'usage'), { recursive: true });
      await writeFile(limitsFile, limitsText(NOW - 1000));
      expect(await view()).toEqual([
        ['five_hour', 42],
        ['seven_day', 60],
        ['seven_day_opus', 9],
      ]);
    });

    it('drops expired windows and has no current data when nothing is left', async () => {
      await session('a', five(80, -1000), NOW - 5000);
      const usage = service();
      const summary = await usage.refresh();
      usage.dispose();
      expect(summary.claude.limits).toBeNull();
    });

    it('ignores invalid, oversized and oddly named files', async () => {
      const path = await session('ok', five(12), NOW - 5000);
      const dir = join(path, '..');
      await writeFile(join(dir, 'bad.json'), 'not json');
      await writeFile(join(dir, 'big.json'), ' '.repeat(40_000) + '{}');
      await writeFile(
        join(dir, '.hidden.json'),
        JSON.stringify({ captured_at: sec(NOW), rate_limits: five(99) }),
      );
      await writeFile(join(dir, 'note.txt'), 'x');
      expect(await view()).toEqual([['five_hour', 12]]);
    });

    it('prunes session files older than 8 days and nothing else', async () => {
      const old = await session('old', five(70), NOW - 5000);
      const keep = await session('keep', five(10), NOW - 5000);
      const odd = join(old, '..', '.old-hidden.json');
      await writeFile(odd, 'x');
      await utimes(odd, new Date(NOW - 9 * 86_400_000), new Date(NOW - 9 * 86_400_000));
      await utimes(old, new Date(NOW - 9 * 86_400_000), new Date(NOW - 9 * 86_400_000));
      await utimes(keep, new Date(NOW - 86_400_000), new Date(NOW - 86_400_000));
      expect(await view()).toEqual([['five_hour', 10]]);
      expect(existsSync(old)).toBe(false);
      expect((await readdir(join(old, '..'))).sort()).toEqual(['.old-hidden.json', 'keep.json']);
    });

    it('a changed session file is picked up on the next refresh', async () => {
      const usage = service();
      const path = await session('a', five(10), NOW - 5000);
      await usage.refresh();
      await session('a', five(55), NOW - 1000);
      await utimes(path, new Date(NOW), new Date(NOW + 5000));
      const summary = await usage.refresh();
      usage.dispose();
      expect(summary.claude.limits?.windows[0]?.usedPercent).toBe(55);
    });
  });
});
