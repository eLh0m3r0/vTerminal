import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
  renameSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ListingDates, TransferProgress, TransferRequest } from '@shared/explorer/types';
import type { HostFs } from '@shared/host/types';
import { listDirectory } from '../../../src/main/services/fs/listing';
import {
  runTransfer,
  type ConflictChoice,
  type ConflictQuestion,
} from '../../../src/main/services/fs/transfer';
import { tempDir, testHost } from './helpers/host';

/** Paths "moved to the Trash" by the host of these tests. */
const trashed: string[] = [];
const host = testHost((path) => {
  trashed.push(path);
  rmSync(path, { recursive: true });
  return Promise.resolve(null);
});
let dir: string;
let root: string;
let outside: string;

beforeEach(() => {
  dir = tempDir('vt-explorer-');
  root = join(dir, 'root');
  outside = join(dir, 'outside');
  mkdirSync(root);
  mkdirSync(outside);
});
afterEach(() => {
  chmodSync(dir, 0o755);
  rmSync(dir, { recursive: true, force: true });
});

describe('listDirectory: nasty symlinks', () => {
  beforeEach(() => {
    mkdirSync(join(root, 'dir', 'deep'), { recursive: true });
    writeFileSync(join(root, 'file.txt'), 'hello');
    writeFileSync(join(outside, 'secret.txt'), 'x');
    symlinkSync('file.txt', join(root, 'to-file'));
    symlinkSync('dir', join(root, 'to-dir'));
    symlinkSync('missing', join(root, 'broken'));
    symlinkSync('self', join(root, 'self')); // a link to itself (ELOOP)
    symlinkSync('.', join(root, 'dot')); // the folder containing it
    symlinkSync('..', join(root, 'dir', 'deep', 'up')); // an ancestor
    symlinkSync(outside, join(root, 'outside-link'));
    symlinkSync(join(root, 'to-dir'), join(root, 'chain')); // link → link → dir
    symlinkSync('../../', join(root, 'dir', 'escape')); // resolves outside (to dir)
  });

  it('classifies every case', async () => {
    const listing = await listDirectory(host.fs, root, { logical: root, real: root });
    const byName = Object.fromEntries(listing.entries.map((entry) => [entry.name, entry]));
    expect(byName['file.txt']).toMatchObject({ kind: 'file', size: 5 });
    expect(byName['file.txt']?.link).toBeUndefined();
    expect(byName['to-file']).toMatchObject({
      kind: 'file',
      link: { target: 'file.txt', state: 'ok', outside: false },
    });
    expect(byName['to-dir']).toMatchObject({ kind: 'directory', link: { state: 'ok' } });
    expect(byName.broken).toMatchObject({
      kind: 'file',
      link: { target: 'missing', state: 'broken' },
    });
    expect(byName.self).toMatchObject({ link: { state: 'broken' } });
    expect(byName.dot).toMatchObject({ kind: 'directory', link: { state: 'cycle' } });
    expect(byName['outside-link']).toMatchObject({
      kind: 'directory',
      link: { state: 'ok', outside: true },
    });
    expect(byName.chain).toMatchObject({ kind: 'directory', link: { state: 'ok' } });
  });

  it('detects cycles through ancestors and inside linked folders', async () => {
    const deep = await listDirectory(host.fs, join(root, 'dir', 'deep'), {
      logical: root,
      real: root,
    });
    expect(deep.entries.find((e) => e.name === 'up')?.link?.state).toBe('cycle');
    // Listing through the link: same entries, logical paths below the link.
    const through = await listDirectory(host.fs, join(root, 'to-dir'), {
      logical: root,
      real: root,
    });
    expect(through.entries.map((e) => e.path).sort()).toEqual([
      join(root, 'to-dir', 'deep'),
      join(root, 'to-dir', 'escape'),
    ]);
    expect(through.entries.find((e) => e.name === 'escape')?.link).toMatchObject({
      state: 'cycle',
      outside: true,
    });
  });

  it('works when the workspace root itself is a symlink', async () => {
    const linkRoot = join(dir, 'link-root');
    symlinkSync(root, linkRoot);
    const listing = await listDirectory(host.fs, linkRoot, { logical: linkRoot, real: root });
    expect(listing.entries.find((e) => e.name === 'file.txt')?.path).toBe(
      join(linkRoot, 'file.txt'),
    );
    expect(listing.entries.find((e) => e.name === 'outside-link')?.link?.outside).toBe(true);
    expect(listing.entries.find((e) => e.name === 'to-dir')?.link?.outside).toBe(false);
  });

  it('reports unreadable folders as permission-denied', async () => {
    mkdirSync(join(root, 'locked'));
    chmodSync(join(root, 'locked'), 0o000);
    try {
      await expect(
        listDirectory(host.fs, join(root, 'locked'), { logical: root, real: root }),
      ).rejects.toMatchObject({ code: 'permission-denied' });
    } finally {
      chmodSync(join(root, 'locked'), 0o755);
    }
  });
});

describe('listDirectory: dates', () => {
  const old = new Date('2020-05-05T12:00:00Z');
  const list = (fs = host.fs, dates: ListingDates = 'added'): ReturnType<typeof listDirectory> =>
    listDirectory(fs, root, { logical: root, real: root }, dates);

  it('an old file moved into the folder was added now', async () => {
    const started = Date.now();
    writeFileSync(join(outside, 'old.txt'), 'x');
    // Setting an older modification date also moves the creation date back (APFS, HFS+).
    utimesSync(join(outside, 'old.txt'), old, old);
    expect((await host.fs.lstat(join(outside, 'old.txt'))).birthtimeMs).toBe(old.getTime());
    renameSync(join(outside, 'old.txt'), join(root, 'old.txt'));
    mkdirSync(join(root, 'folder'));
    symlinkSync(join(root, 'old.txt'), join(root, 'link'));
    symlinkSync('/nonexistent', join(root, 'broken'));

    const listing = await list();
    expect(listing.dates).toBe('added');
    expect(listing.entries.map((entry) => entry.name).sort()).toEqual([
      'broken',
      'folder',
      'link',
      'old.txt',
    ]);
    // 2 s of tolerance: the volume's clock granularity.
    for (const entry of listing.entries) {
      expect(entry.addedMs).toBeGreaterThan(started - 2000);
      expect(entry.addedMs).toBeLessThan(Date.now() + 2000);
    }
    const modified = await list(host.fs, 'modified');
    const file = modified.entries.find((entry) => entry.name === 'old.txt');
    expect(file?.mtimeMs).toBe(old.getTime());
    expect(file?.addedMs).toBeUndefined();
  });

  it('falls back to the creation, then the modification date', async () => {
    writeFileSync(join(root, 'a'), '');
    utimesSync(join(root, 'a'), old, old);
    const noDates = Object.create(host.fs) as HostFs;
    noDates.addedTimes = () => Promise.resolve(new Map());
    expect((await list(noDates)).entries[0]?.addedMs).toBe(old.getTime());
    const born = Object.create(noDates) as HostFs;
    born.lstat = async (path) => ({ ...(await host.fs.lstat(path)), birthtimeMs: 1000 });
    expect((await list(born)).entries[0]?.addedMs).toBe(1000);
    born.lstat = async (path) => ({ ...(await host.fs.lstat(path)), birthtimeMs: 0 });
    expect((await list(born)).entries[0]?.addedMs).toBe(old.getTime());
    born.lstat = async (path) => ({ ...(await host.fs.lstat(path)), birthtimeMs: 0, mtimeMs: 0 });
    expect((await list(born)).entries[0]?.addedMs).toBeUndefined();
  });

  it('a host without added dates (SFTP) answers with modification dates and says so', async () => {
    writeFileSync(join(root, 'a'), '');
    utimesSync(join(root, 'a'), old, old);
    const remote = Object.create(host.fs, { addedTimes: { value: undefined } }) as HostFs;
    const listing = await list(remote);
    expect(listing.dates).toBe('modified');
    expect(listing.entries[0]).toMatchObject({ mtimeMs: old.getTime() });
  });
});

describe('listDirectory: 10 000 entries', () => {
  it('lists a huge folder within the explorer budget', async () => {
    const big = join(root, 'big');
    mkdirSync(big);
    for (let i = 0; i < 10_000; i += 1) writeFileSync(join(big, `file-${i}.txt`), '');
    // Warm-up once (first touch of the folder), then measure.
    await listDirectory(host.fs, big, { logical: root, real: root }, 'none');
    const started = performance.now();
    const listing = await listDirectory(host.fs, big, { logical: root, real: root }, 'none');
    const plain = performance.now() - started;
    const detailed = performance.now();
    await listDirectory(host.fs, big, { logical: root, real: root }, 'modified');
    const withStats = performance.now() - detailed;
    const addedStarted = performance.now();
    let stats = 0;
    const counting = Object.create(host.fs) as HostFs;
    counting.lstat = (path) => {
      stats += 1;
      return host.fs.lstat(path);
    };
    const byAdded = await listDirectory(counting, big, { logical: root, real: root }, 'added');
    const withAdded = performance.now() - addedStarted;
    expect(byAdded.entries.every((entry) => (entry.addedMs ?? 0) > 0)).toBe(true);
    expect(stats).toBe(0); // one pass over the folder, no lstat per entry
    expect(listing.entries).toHaveLength(10_000);
    console.info(
      `[perf] listDirectory 10 000 entries: ${plain.toFixed(1)} ms (with stats ${withStats.toFixed(1)} ms, with added dates ${withAdded.toFixed(1)} ms)`,
    );
    // Generous bounds: other suites may load the machine; the measured numbers are logged.
    expect(plain).toBeLessThan(150);
    expect(withStats).toBeLessThan(600);
    expect(withAdded).toBeLessThan(300);
  });
});

// ---------------------------------------------------------------------------------------------

interface Harness {
  readonly questions: ConflictQuestion[];
  readonly trashed: string[];
  readonly progress: TransferProgress[];
}

function run(
  request: Omit<TransferRequest, 'jobId' | 'workspaceId'>,
  answers: { choice: ConflictChoice; all: boolean }[] = [],
  controller = new AbortController(),
): Promise<ReturnType<typeof runTransfer> extends Promise<infer R> ? R & Harness : never> {
  const harness: Harness = { questions: [], trashed, progress: [] };
  trashed.length = 0;
  return runTransfer(
    { jobId: 'job', workspaceId: 'ws', ...request },
    {
      host,
      localFs: host.fs,
      localTrash: true,
      ask: (question) => {
        harness.questions.push(question);
        return Promise.resolve(answers.shift() ?? { choice: 'stop', all: false });
      },
      signal: controller.signal,
      onProgress: (progress) => harness.progress.push(progress),
    },
  ).then((result) => ({ ...result, ...harness }));
}

describe('runTransfer', () => {
  beforeEach(() => {
    mkdirSync(join(root, 'src', 'nested'), { recursive: true });
    mkdirSync(join(root, 'dst'));
    writeFileSync(join(root, 'a.txt'), 'A');
    writeFileSync(join(root, 'b.txt'), 'B');
    writeFileSync(join(root, 'src', 'nested', 'n.txt'), 'N');
  });

  it('moves items and skips moves into the folder they are already in', async () => {
    const result = await run({
      kind: 'move',
      sources: [join(root, 'a.txt'), join(root, 'dst', '..', 'b.txt').replace('/dst/..', '')],
      targetDir: join(root, 'dst'),
    });
    expect(result.items.map((item) => item.status)).toEqual(['done', 'done']);
    expect(readdirSync(join(root, 'dst')).sort()).toEqual(['a.txt', 'b.txt']);
    const again = await run({
      kind: 'move',
      sources: [join(root, 'dst', 'a.txt')],
      targetDir: join(root, 'dst'),
    });
    expect(again.items[0]?.status).toBe('skipped');
  });

  it('copies with progress and keeps both automatically when copying into the same folder', async () => {
    const result = await run({ kind: 'copy', sources: [join(root, 'a.txt')], targetDir: root });
    expect(result.items[0]).toMatchObject({ status: 'done', target: join(root, 'a copy.txt') });
    expect(readFileSync(join(root, 'a copy.txt'), 'utf8')).toBe('A');
    const last = result.progress.at(-1);
    expect(last).toMatchObject({ doneItems: 1, totalItems: 1, doneBytes: 1, totalBytes: 1 });
  });

  it('duplicates next to the original with Finder names', async () => {
    const result = await run({
      kind: 'duplicate',
      sources: [join(root, 'a.txt'), join(root, 'src')],
      targetDir: root,
    });
    expect(result.items.map((item) => item.target)).toEqual([
      join(root, 'a copy.txt'),
      join(root, 'src copy'),
    ]);
    expect(readFileSync(join(root, 'src copy', 'nested', 'n.txt'), 'utf8')).toBe('N');
    const second = await run({
      kind: 'duplicate',
      sources: [join(root, 'a.txt')],
      targetDir: root,
    });
    expect(second.items[0]?.target).toBe(join(root, 'a copy 2.txt'));
  });

  it('asks about conflicts: replace (via Trash), keep both, skip', async () => {
    writeFileSync(join(root, 'dst', 'a.txt'), 'old A');
    writeFileSync(join(root, 'dst', 'b.txt'), 'old B');
    mkdirSync(join(root, 'dst', 'src'));
    const result = await run(
      {
        kind: 'copy',
        sources: [join(root, 'a.txt'), join(root, 'b.txt'), join(root, 'src')],
        targetDir: join(root, 'dst'),
      },
      [
        { choice: 'replace', all: false },
        { choice: 'keepBoth', all: false },
        { choice: 'skip', all: false },
      ],
    );
    expect(result.questions.map((q) => [q.name, q.folder, q.isDirectory, q.more])).toEqual([
      ['a.txt', 'dst', false, true],
      ['b.txt', 'dst', false, true],
      ['src', 'dst', true, false],
    ]);
    expect(result.items.map((item) => item.status)).toEqual(['done', 'done', 'skipped']);
    expect(result.items[0]?.replaced).toBe(true);
    expect(result.trashed).toEqual([join(root, 'dst', 'a.txt')]);
    expect(readFileSync(join(root, 'dst', 'a.txt'), 'utf8')).toBe('A');
    expect(readFileSync(join(root, 'dst', 'b.txt'), 'utf8')).toBe('old B');
    expect(readFileSync(join(root, 'dst', 'b copy.txt'), 'utf8')).toBe('B');
  });

  it('applies an answer to all remaining conflicts, and Stop cancels the rest', async () => {
    writeFileSync(join(root, 'dst', 'a.txt'), 'x');
    writeFileSync(join(root, 'dst', 'b.txt'), 'x');
    const all = await run(
      {
        kind: 'copy',
        sources: [join(root, 'a.txt'), join(root, 'b.txt')],
        targetDir: join(root, 'dst'),
      },
      [{ choice: 'skip', all: true }],
    );
    expect(all.questions).toHaveLength(1);
    expect(all.items.map((item) => item.status)).toEqual(['skipped', 'skipped']);
    const stopped = await run(
      {
        kind: 'move',
        sources: [join(root, 'a.txt'), join(root, 'b.txt')],
        targetDir: join(root, 'dst'),
      },
      [{ choice: 'stop', all: false }],
    );
    expect(stopped.cancelled).toBe(true);
    expect(stopped.items.map((item) => item.status)).toEqual(['cancelled', 'cancelled']);
    expect(existsSync(join(root, 'a.txt'))).toBe(true);
  });

  it('rejects moving or copying a folder into itself and replacing a folder that holds the source', async () => {
    const into = await run({
      kind: 'move',
      sources: [join(root, 'src')],
      targetDir: join(root, 'src', 'nested'),
    });
    expect(into.items[0]).toMatchObject({ status: 'failed', error: { code: 'intoItself' } });
    const copyInto = await run({
      kind: 'copy',
      sources: [join(root, 'src')],
      targetDir: join(root, 'src'),
    });
    expect(copyInto.items[0]).toMatchObject({ status: 'failed', error: { code: 'intoItself' } });
    // Moving src/nested/nested-up out to root/src... root already has "src" which contains it.
    mkdirSync(join(root, 'src', 'nested', 'src'));
    const holds = await run({
      kind: 'move',
      sources: [join(root, 'src', 'nested', 'src')],
      targetDir: root,
    });
    expect(holds.items[0]).toMatchObject({ status: 'failed', error: { code: 'containsSource' } });
    expect(holds.questions).toHaveLength(0);
  });

  it('reports per-item errors and continues with the others', async () => {
    mkdirSync(join(root, 'ro'));
    chmodSync(join(root, 'ro'), 0o555);
    try {
      const result = await run({
        kind: 'copy',
        sources: [join(root, 'a.txt'), join(root, 'missing.txt')],
        targetDir: join(root, 'ro'),
      });
      expect(result.items.map((item) => [item.status, item.error?.code])).toEqual([
        ['failed', 'permission-denied'],
        ['failed', 'not-found'],
      ]);
    } finally {
      chmodSync(join(root, 'ro'), 0o755);
    }
  });

  it('drops nested sources (moving a folder moves its contents)', async () => {
    const result = await run({
      kind: 'move',
      sources: [join(root, 'src'), join(root, 'src', 'nested', 'n.txt')],
      targetDir: join(root, 'dst'),
    });
    expect(result.items).toHaveLength(1);
    expect(existsSync(join(root, 'dst', 'src', 'nested', 'n.txt'))).toBe(true);
  });

  it('imports dropped files, and ⌘-drops move them', async () => {
    writeFileSync(join(outside, 'dropped.txt'), 'D');
    const copied = await run({
      kind: 'import',
      sources: [join(outside, 'dropped.txt')],
      targetDir: root,
    });
    expect(copied.items[0]?.status).toBe('done');
    expect(existsSync(join(outside, 'dropped.txt'))).toBe(true);
    writeFileSync(join(outside, 'moved.txt'), 'M');
    await run({
      kind: 'import',
      move: true,
      sources: [join(outside, 'moved.txt')],
      targetDir: root,
    });
    expect(existsSync(join(outside, 'moved.txt'))).toBe(false);
    expect(readFileSync(join(root, 'moved.txt'), 'utf8')).toBe('M');
  });

  it('cancels between items and keeps finished ones', async () => {
    const controller = new AbortController();
    const many = Array.from({ length: 30 }, (_, i) => {
      const path = join(root, `f${i}.bin`);
      writeFileSync(path, Buffer.alloc(1024));
      return path;
    });
    const pending = run(
      { kind: 'copy', sources: many, targetDir: join(root, 'dst') },
      [],
      controller,
    );
    controller.abort();
    const result = await pending;
    expect(result.cancelled).toBe(true);
    expect(
      result.items.every((item) => item.status === 'cancelled' || item.status === 'done'),
    ).toBe(true);
    const copied = readdirSync(join(root, 'dst'));
    expect(copied.length).toBe(result.items.filter((item) => item.status === 'done').length);
  });

  it('fails cleanly when the destination is not a folder', async () => {
    await expect(
      run({ kind: 'copy', sources: [join(root, 'a.txt')], targetDir: join(root, 'b.txt') }),
    ).rejects.toMatchObject({ code: 'not-a-directory' });
  });
});
