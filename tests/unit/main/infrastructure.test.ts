import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Notice } from '@shared/ipc/services/app';
import { createFileLogger } from '../../../src/main/log';
import { NoticeCenter } from '../../../src/main/notices';
import {
  asidePath,
  writeFileAtomic,
  writeFileAtomicSync,
} from '../../../src/main/services/persistence/atomicFile';
import { DebouncedWriter } from '../../../src/main/services/persistence/debouncedWriter';
import { SerialFileWriter } from '../../../src/main/services/persistence/serialFileWriter';
import { MIN_WINDOW, visibleBounds } from '../../../src/main/windowBounds';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'vt-infra-'));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(dir, { recursive: true, force: true });
});

describe('atomic file writes', () => {
  it('writes, replaces and sets the mode for new files', async () => {
    const file = join(dir, 'a.json');
    await writeFileAtomic(file, 'one');
    expect(readFileSync(file, 'utf8')).toBe('one');
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await writeFileAtomic(file, new TextEncoder().encode('two'), 0o644);
    expect(readFileSync(file, 'utf8')).toBe('two');
    writeFileAtomicSync(file, 'three');
    expect(readFileSync(file, 'utf8')).toBe('three');
    expect(readdirSync(dir)).toEqual(['a.json']);
  });

  it('rethrows and leaves nothing behind when the directory is missing', async () => {
    const nested = join(dir, 'missing', 'f');
    await expect(writeFileAtomic(nested, 'x')).rejects.toThrow();
    expect(() => {
      writeFileAtomicSync(nested, 'x');
    }).toThrow();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('asidePath stamps a label and a filesystem-safe timestamp', () => {
    expect(asidePath('/x/state.json', 'corrupt', new Date('2026-01-02T03:04:05.678Z'))).toBe(
      '/x/state.json.corrupt-2026-01-02T03-04-05-678Z',
    );
  });
});

describe('SerialFileWriter', () => {
  it('writes through a symlink: the link stays, its target gets the content', async () => {
    const real = join(dir, 'dotfiles');
    mkdirSync(real);
    writeFileSync(join(real, 'settings.json'), 'old');
    const link = join(dir, 'settings.json');
    symlinkSync(join(real, 'settings.json'), link);
    const writer = new SerialFileWriter(link);
    expect(await writer.write(() => 'async')).toBe(true);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(real, 'settings.json'), 'utf8')).toBe('async');
    writer.writeSync('sync');
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(real, 'settings.json'), 'utf8')).toBe('sync');
    // A dangling link is followed too: the file is created where the link points.
    const dangling = join(dir, 'state.json');
    symlinkSync('dotfiles/state.json', dangling);
    new SerialFileWriter(dangling).writeSync('created');
    expect(readlinkSync(dangling)).toBe('dotfiles/state.json');
    expect(readFileSync(join(real, 'state.json'), 'utf8')).toBe('created');
    expect(readdirSync(dir).sort()).toEqual(['dotfiles', 'settings.json', 'state.json']);
    expect(readdirSync(real).sort()).toEqual(['settings.json', 'state.json']);
  });

  it('a write superseded by writeSync leaves no temp file; temps of dead runs are cleaned up', async () => {
    const file = join(dir, 's.json');
    writeFileSync(join(dir, '.s.json.999999.0badcafe.tmp'), 'left by a crashed run');
    const writer = new SerialFileWriter(file);
    expect(readdirSync(dir)).toEqual([]);
    let started: () => void = () => undefined;
    const produced = new Promise<void>((resolve) => {
      started = resolve;
    });
    const inFlight = writer.write(() => {
      started();
      return 'x'.repeat(4 * 1024 * 1024);
    });
    await produced;
    writer.writeSync('final');
    expect(readFileSync(file, 'utf8')).toBe('final');
    // If the process lives on, the superseded write removes its temp file; if it ends right
    // here (quit), the next start does (see above).
    expect(await inFlight).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('final');
    expect(readdirSync(dir)).toEqual(['s.json']);
  });

  it('runs writes one after another, each producing its content when it starts', async () => {
    const file = join(dir, 's.json');
    const writer = new SerialFileWriter(file);
    let state = 'a';
    const seen: (string | null)[] = [];
    const produce = (): string => {
      seen.push(existsSync(file) ? readFileSync(file, 'utf8') : null);
      return state;
    };
    const first = writer.write(produce);
    const second = writer.write(produce);
    state = 'b';
    expect(await Promise.all([first, second])).toEqual([true, true]);
    // The second write started only after the first had landed, and saw the latest state.
    expect(seen).toEqual([null, 'b']);
    expect(readFileSync(file, 'utf8')).toBe('b');
  });

  it('a later writeSync supersedes a write that is still in flight', async () => {
    const file = join(dir, 's.json');
    const writer = new SerialFileWriter(file);
    let started: () => void = () => undefined;
    const produced = new Promise<void>((resolve) => {
      started = resolve;
    });
    const inFlight = writer.write(() => {
      started();
      return 'old';
    });
    await produced;
    writer.writeSync('final');
    expect(await inFlight).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('final');
    expect(readdirSync(dir)).toEqual(['s.json']);
    // Writes queued after the sync write are newer and land normally.
    expect(await writer.write(() => 'newer')).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('newer');
  });

  it('skips when produce returns null and retries while isCurrent says the base changed', async () => {
    const file = join(dir, 's.json');
    const writer = new SerialFileWriter(file);
    expect(await writer.write(() => null)).toBe(false);
    expect(existsSync(file)).toBe(false);
    let checks = 0;
    let produced = 0;
    const ok = await writer.write(() => `v${(produced += 1)}`, {
      isCurrent: () => (checks += 1) >= 3,
    });
    expect(ok).toBe(true);
    expect(readFileSync(file, 'utf8')).toBe('v3');
    await expect(writer.write(() => 'x', { isCurrent: () => false })).rejects.toThrow(
      /kept changing/,
    );
    expect(readdirSync(dir)).toEqual(['s.json']);
    // A failed write does not block the queue.
    expect(await writer.write(() => 'after')).toBe(true);
  });
});

describe('DebouncedWriter', () => {
  function writer(): {
    instance: DebouncedWriter;
    writes: number[];
    syncWrites: number[];
    errors: unknown[];
    fail: { next: boolean };
  } {
    const writes: number[] = [];
    const syncWrites: number[] = [];
    const errors: unknown[] = [];
    const fail = { next: false };
    const instance = new DebouncedWriter({
      delayMs: 50,
      write: () => {
        writes.push(Date.now());
        if (fail.next) {
          fail.next = false;
          return Promise.reject(new Error('disk full'));
        }
        return Promise.resolve();
      },
      writeSync: () => {
        syncWrites.push(1);
        if (fail.next) throw new Error('sync failure');
      },
      onError: (error) => errors.push(error),
    });
    return { instance, writes, syncWrites, errors, fail };
  }

  it('coalesces scheduled saves into one write after the quiet period', async () => {
    vi.useFakeTimers();
    const { instance, writes } = writer();
    instance.schedule();
    vi.advanceTimersByTime(30);
    instance.schedule();
    vi.advanceTimersByTime(30);
    expect(writes).toHaveLength(0);
    expect(instance.pending).toBe(true);
    await vi.advanceTimersByTimeAsync(30);
    expect(writes).toHaveLength(1);
    expect(instance.pending).toBe(false);
  });

  it('flush writes immediately and only when dirty', async () => {
    const { instance, writes } = writer();
    await instance.flush();
    expect(writes).toHaveLength(0);
    instance.schedule();
    await instance.flush();
    expect(writes).toHaveLength(1);
    await instance.flush();
    expect(writes).toHaveLength(1);
  });

  it('flushSync writes again when an async write is still in flight (quit right after a change)', async () => {
    let finish: () => void = () => undefined;
    const syncWrites: number[] = [];
    const instance = new DebouncedWriter({
      delayMs: 50,
      write: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
      writeSync: () => {
        syncWrites.push(1);
      },
      onError: () => undefined,
    });
    instance.schedule();
    const flushing = instance.flush();
    expect(instance.pending).toBe(true);
    instance.flushSync();
    expect(syncWrites).toHaveLength(1);
    finish();
    await flushing;
    expect(instance.pending).toBe(false);
  });

  it('flushSync writes pending data synchronously', () => {
    const { instance, writes, syncWrites } = writer();
    instance.flushSync();
    expect(syncWrites).toHaveLength(0);
    instance.schedule();
    instance.flushSync();
    expect(syncWrites).toHaveLength(1);
    expect(writes).toHaveLength(0);
    expect(instance.pending).toBe(false);
  });

  it('reports errors instead of throwing', async () => {
    const { instance, errors, fail } = writer();
    fail.next = true;
    instance.schedule();
    await instance.flush();
    fail.next = true;
    instance.schedule();
    instance.flushSync();
    expect(errors.map((e) => (e as Error).message)).toEqual(['disk full', 'sync failure']);
  });
});

describe('file logger', () => {
  it('appends formatted lines', () => {
    const file = join(dir, 'main.log');
    const logger = createFileLogger(file);
    logger.info('hello', { a: 1 });
    logger.warn('plain', 'text detail');
    logger.error('boom', new Error('bad'));
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    logger.info('circular', circular);
    const first = readFileSync(file, 'utf8');
    expect(first).toMatch(/^\d{4}-\d\d-\d\dT.* INFO hello \{"a":1\}\n/);
    expect(first).toContain('WARN plain text detail');
    expect(first).toContain('ERROR boom Error: bad');
    expect(first).toContain('INFO circular [unserializable detail]');
    expect(existsSync(`${file}.1`)).toBe(false);
  });

  it('rotates to .1 at the size cap', () => {
    const file = join(dir, 'main.log');
    const logger = createFileLogger(file, 400);
    for (let i = 0; i < 20; i += 1) logger.info(`line ${i}`);
    expect(existsSync(`${file}.1`)).toBe(true);
    expect(statSync(file).size).toBeLessThanOrEqual(400);
    expect(readFileSync(file, 'utf8')).toContain('line 19');
  });

  it('counts bytes, not characters, against the cap', () => {
    const file = join(dir, 'utf8.log');
    const logger = createFileLogger(file, 300);
    for (let i = 0; i < 10; i += 1) {
      logger.info('ž'.repeat(40));
      expect(statSync(file).size).toBeLessThanOrEqual(300);
    }
  });

  it('writes a single line larger than the cap instead of dropping it', () => {
    const file = join(dir, 'big.log');
    createFileLogger(file, 50).info('x'.repeat(100));
    expect(readFileSync(file, 'utf8')).toContain('x'.repeat(100));
    expect(existsSync(`${file}.1`)).toBe(false);
  });

  it('continues an existing log and never throws', () => {
    const file = join(dir, 'existing.log');
    writeFileSync(file, 'x'.repeat(390));
    createFileLogger(file, 400).info('next');
    expect(existsSync(`${file}.1`)).toBe(true);
    const broken = createFileLogger(join(dir, 'missing', 'x.log'));
    expect(() => {
      broken.error('nowhere to write');
    }).not.toThrow();
  });
});

describe('NoticeCenter', () => {
  it('queues until taken, then delivers live; pause queues again', () => {
    const center = new NoticeCenter();
    center.push({ level: 'info', key: 'common.ok' });
    const live: Notice[] = [];
    const queued = center.take((notice) => live.push(notice));
    expect(queued).toHaveLength(1);
    expect(queued[0]?.id).toMatch(/[0-9a-f-]{36}/);
    center.push({ level: 'error', key: 'common.cancel', params: { a: 1 } });
    expect(live).toMatchObject([{ level: 'error', key: 'common.cancel', params: { a: 1 } }]);
    center.pause();
    center.push({ level: 'warning', key: 'common.close' });
    expect(live).toHaveLength(1);
    expect(center.take(() => undefined).map((n) => n.key)).toEqual(['common.close']);
  });
});

describe('visibleBounds', () => {
  const display = { x: 0, y: 0, width: 1920, height: 1080 };
  const second = { x: 1920, y: 0, width: 1440, height: 900 };

  it('keeps bounds that are on a display', () => {
    expect(visibleBounds({ x: 100, y: 100, width: 1000, height: 700 }, [display])).toEqual({
      x: 100,
      y: 100,
      width: 1000,
      height: 700,
    });
    expect(visibleBounds({ x: 2000, y: 50, width: 800, height: 600 }, [display, second])).toEqual({
      x: 2000,
      y: 50,
      width: 800,
      height: 600,
    });
  });

  it('drops bounds that are mostly off screen (disconnected display)', () => {
    expect(visibleBounds({ x: 2000, y: 50, width: 800, height: 600 }, [display])).toBeNull();
    expect(visibleBounds({ x: 1500, y: 100, width: 1000, height: 600 }, [display])).toBeNull();
    expect(visibleBounds({ x: 1300, y: 100, width: 1000, height: 600 }, [display])).not.toBeNull();
    expect(visibleBounds(null, [display])).toBeNull();
    expect(visibleBounds({ x: 0, y: 0, width: 800, height: 600 }, [])).toBeNull();
  });

  it('enforces the minimum window size', () => {
    expect(visibleBounds({ x: 0, y: 0, width: 200, height: 150 }, [display])).toEqual({
      x: 0,
      y: 0,
      width: MIN_WINDOW.width,
      height: MIN_WINDOW.height,
    });
  });
});
