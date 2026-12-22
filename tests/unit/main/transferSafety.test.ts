/**
 * Regression tests for the transfer engine's data-safety rules (review 1, #2 #4 #17):
 * Replace never destroys the destination before the replacement is complete (cancel, errors,
 * a full disk, moves across volumes), the replaced item goes to the Trash where it can be put
 * back, and "same item" / "into itself" / "contains the source" are decided by identity
 * (real paths, device + inode) instead of by comparing strings — symlinked parents,
 * case-insensitive volumes and Unicode normalisation included.
 */
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { TransferRequest } from '@shared/explorer/types';
import type { HostFs } from '@shared/host/types';
import {
  runTransfer,
  type ConflictChoice,
  type ConflictQuestion,
} from '../../../src/main/services/fs/transfer';
import { writeFileAtomicSync } from '../../../src/main/services/persistence/atomicFile';
import { tempDir, testHost } from './helpers/host';
import { mountVolume, volumeWith, type TestVolume, VOLUME_TIMEOUT_MS } from './helpers/volume';

const NFC = 'café';
const NFD = 'café';

/** A Trash stand-in: items move into `dir` (same volume) and the place is reported. */
function trashInto(dir: string): {
  readonly trashed: string[];
  readonly item: (path: string) => Promise<string>;
} {
  const trashed: string[] = [];
  let count = 0;
  return {
    trashed,
    item: (path) => {
      mkdirSync(dir, { recursive: true });
      count += 1;
      const place = join(dir, `${count}-${basename(path)}`);
      renameSync(path, place);
      trashed.push(path);
      return Promise.resolve(place);
    },
  };
}

interface Run {
  readonly items: Awaited<ReturnType<typeof runTransfer>>['items'];
  readonly cancelled: boolean;
  readonly questions: ConflictQuestion[];
  readonly replaced: { target: string; trashedTo: string }[];
}

async function run(
  request: Omit<TransferRequest, 'jobId' | 'workspaceId'>,
  options: {
    readonly trashDir: string | null;
    readonly answer?: ConflictChoice;
    /**
     * Cancel the job: when the conflict was answered (before anything was copied) or right
     * after the copy/move of the item started (in the middle of the data).
     */
    readonly abort?: 'onAnswer' | 'whileCopying';
    readonly localTrash?: boolean;
    readonly localFs?: HostFs;
    /** Runs before an item goes to the Trash (a slow Trash). */
    readonly beforeTrash?: () => Promise<void>;
  },
): Promise<Run & { trash: ReturnType<typeof trashInto> | null }> {
  const trash = options.trashDir !== null ? trashInto(options.trashDir) : null;
  const local = testHost(
    trash
      ? async (path) => {
          await options.beforeTrash?.();
          return trash.item(path);
        }
      : undefined,
  );
  const controller = new AbortController();
  const started = new Set(['copy', 'rename', 'importLocal', 'exportLocal']);
  const fs = new Proxy(local.fs, {
    get(target, property, receiver) {
      const value: unknown = Reflect.get(target, property, receiver);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]): unknown => {
        if (options.abort === 'whileCopying' && started.has(String(property)))
          setImmediate(() => {
            controller.abort();
          });
        return (value as (...a: unknown[]) => unknown).apply(target, args);
      };
    },
  });
  const host = Object.assign(Object.create(local) as typeof local, { fs });
  const questions: ConflictQuestion[] = [];
  const replaced: { target: string; trashedTo: string }[] = [];
  const result = await runTransfer(
    { jobId: 'job', workspaceId: 'ws', ...request },
    {
      host,
      localFs: options.localFs ?? host.fs,
      localTrash: options.localTrash ?? trash !== null,
      signal: controller.signal,
      ask: (question) => {
        questions.push(question);
        if (options.abort === 'onAnswer') controller.abort();
        return Promise.resolve({ choice: options.answer ?? 'replace', all: false });
      },
      onProgress: () => undefined,
      onReplaced: (target, trashedTo) => {
        replaced.push({ target, trashedTo });
      },
    },
  );
  return { ...result, questions, replaced, trash };
}

/** Names in a folder that look like leftovers of an unfinished operation. */
function litter(dir: string): string[] {
  return readdirSync(dir).filter((name) => name.includes('vterm'));
}

const BIG = 48 * 1024 * 1024;
let bigFile: string;
let shared: string;

beforeAll(() => {
  shared = tempDir('vt-safety-shared-');
  bigFile = join(shared, 'big.bin');
  writeFileSync(bigFile, randomBytes(BIG));
});
afterAll(() => {
  rmSync(shared, { recursive: true, force: true });
});

let dir: string;
beforeEach(() => {
  dir = tempDir('vt-safety-');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('Replace keeps the destination until the replacement is complete', () => {
  it('cancelling the copy keeps the original and leaves no temp files', async () => {
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'dst'));
    renameSync(bigFile, join(dir, 'src', 'data.bin'));
    try {
      writeFileSync(join(dir, 'dst', 'data.bin'), 'ORIGINAL');
      for (const abort of ['onAnswer', 'whileCopying'] as const) {
        const result = await run(
          { kind: 'copy', sources: [join(dir, 'src', 'data.bin')], targetDir: join(dir, 'dst') },
          { trashDir: join(dir, 'trash'), abort },
        );
        expect(result.items[0]?.status).toBe('cancelled');
        expect(readFileSync(join(dir, 'dst', 'data.bin'), 'utf8')).toBe('ORIGINAL');
        expect(result.trash?.trashed).toEqual([]);
        expect(litter(join(dir, 'dst'))).toEqual([]);
      }
    } finally {
      renameSync(join(dir, 'src', 'data.bin'), bigFile);
    }
  });

  it('a copy that fails half-way (unreadable file) keeps the original folder', async () => {
    mkdirSync(join(dir, 'src', 'tree'), { recursive: true });
    writeFileSync(join(dir, 'src', 'tree', 'a.txt'), 'a');
    writeFileSync(join(dir, 'src', 'tree', 'b.txt'), 'b');
    chmodSync(join(dir, 'src', 'tree', 'b.txt'), 0o000);
    mkdirSync(join(dir, 'dst', 'tree'), { recursive: true });
    writeFileSync(join(dir, 'dst', 'tree', 'keep.txt'), 'KEEP');
    try {
      const result = await run(
        { kind: 'copy', sources: [join(dir, 'src', 'tree')], targetDir: join(dir, 'dst') },
        { trashDir: join(dir, 'trash') },
      );
      expect(result.items[0]).toMatchObject({
        status: 'failed',
        error: { code: 'permission-denied' },
      });
      expect(readdirSync(join(dir, 'dst', 'tree'))).toEqual(['keep.txt']);
      expect(litter(join(dir, 'dst'))).toEqual([]);
    } finally {
      chmodSync(join(dir, 'src', 'tree', 'b.txt'), 0o644);
    }
  });

  it('without a Trash the old item is removed only once the new one is in place', async () => {
    // An export into a local folder with no Trash: Replace deletes permanently.
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'dst', 'tree'), { recursive: true });
    writeFileSync(join(dir, 'dst', 'tree', 'old.txt'), 'OLD');
    renameSync(bigFile, join(dir, 'src', 'tree'));
    try {
      const cancelled = await run(
        { kind: 'export', sources: [join(dir, 'src', 'tree')], targetDir: join(dir, 'dst') },
        { trashDir: null, localTrash: false, abort: 'whileCopying' },
      );
      expect(cancelled.items[0]?.status).toBe('cancelled');
      expect(readFileSync(join(dir, 'dst', 'tree', 'old.txt'), 'utf8')).toBe('OLD');
      expect(litter(join(dir, 'dst'))).toEqual([]);
      const done = await run(
        { kind: 'export', sources: [join(dir, 'src', 'tree')], targetDir: join(dir, 'dst') },
        { trashDir: null, localTrash: false },
      );
      expect(done.items[0]).toMatchObject({ status: 'done', replaced: true });
      expect(done.items[0]?.restorable).toBeUndefined();
      expect(readFileSync(join(dir, 'dst', 'tree')).byteLength).toBe(BIG);
      expect(litter(join(dir, 'dst'))).toEqual([]);
    } finally {
      renameSync(join(dir, 'src', 'tree'), bigFile);
    }
  });

  it('a successful Replace puts the old item in the Trash and reports where (for Undo)', async () => {
    mkdirSync(join(dir, 'dst'));
    writeFileSync(join(dir, 'a.txt'), 'NEW');
    writeFileSync(join(dir, 'dst', 'a.txt'), 'OLD');
    const result = await run(
      { kind: 'move', sources: [join(dir, 'a.txt')], targetDir: join(dir, 'dst') },
      { trashDir: join(dir, 'trash') },
    );
    expect(result.items[0]).toMatchObject({ status: 'done', replaced: true, restorable: true });
    expect(readFileSync(join(dir, 'dst', 'a.txt'), 'utf8')).toBe('NEW');
    expect(result.replaced).toEqual([
      { target: join(dir, 'dst', 'a.txt'), trashedTo: join(dir, 'trash', '1-a.txt') },
    ]);
    expect(readFileSync(join(dir, 'trash', '1-a.txt'), 'utf8')).toBe('OLD');
    expect(litter(join(dir, 'dst'))).toEqual([]);
  });

  describe('while the replaced item is on its way to the Trash', () => {
    const DAYS = 24 * 60 * 60;
    /** `src/notes.md` (last changed three days ago) is about to replace `dst/notes.md`. */
    const oldFile = (): { source: string; target: string } => {
      mkdirSync(join(dir, 'src'));
      mkdirSync(join(dir, 'dst'));
      const source = join(dir, 'src', 'notes.md');
      writeFileSync(source, 'PRECIOUS');
      const then = Date.now() / 1000 - 3 * DAYS;
      utimesSync(source, then, then);
      writeFileSync(join(dir, 'dst', 'notes.md'), 'OLD');
      writeFileSync(join(dir, 'other.txt'), 'other');
      return { source, target: join(dir, 'dst', 'notes.md') };
    };
    const copyOther = (): Promise<void> =>
      testHost().fs.copy(join(dir, 'other.txt'), join(dir, 'dst', `other-${Date.now()}.txt`));

    for (const kind of ['move', 'copy'] as const)
      it(`another copy into the folder does not touch the item of a ${kind}`, async () => {
        const { source, target } = oldFile();
        const result = await run(
          { kind, sources: [source], targetDir: join(dir, 'dst') },
          { trashDir: join(dir, 'trash'), beforeTrash: copyOther },
        );
        expect(result.items[0]).toMatchObject({ status: 'done', replaced: true });
        expect(readFileSync(target, 'utf8')).toBe('PRECIOUS');
        expect(existsSync(source)).toBe(kind === 'copy');
        expect(litter(join(dir, 'dst'))).toEqual([]);
      });

    it('a move that never gets further (quit, crash) leaves the item where it was', async () => {
      const { source, target } = oldFile();
      await new Promise<void>((reached) => {
        void run(
          { kind: 'move', sources: [source], targetDir: join(dir, 'dst') },
          {
            trashDir: join(dir, 'trash'),
            beforeTrash: () => {
              reached();
              return new Promise(() => undefined);
            },
          },
        );
      });
      await copyOther();
      expect(readFileSync(source, 'utf8')).toBe('PRECIOUS');
      expect(readFileSync(target, 'utf8')).toBe('OLD');
      expect(litter(join(dir, 'dst'))).toEqual([]);
    });

    it('a Trash that fails leaves both items as they were', async () => {
      const { source, target } = oldFile();
      const result = await run(
        { kind: 'move', sources: [source], targetDir: join(dir, 'dst') },
        {
          trashDir: join(dir, 'trash'),
          beforeTrash: () => Promise.reject(new Error('no Trash today')),
        },
      );
      expect(result.items[0]?.status).toBe('failed');
      expect(readFileSync(source, 'utf8')).toBe('PRECIOUS');
      expect(readFileSync(target, 'utf8')).toBe('OLD');
      expect(litter(join(dir, 'dst'))).toEqual([]);
    });

    it('a move that fails after the Trash puts the replaced item back', async () => {
      const { source, target } = oldFile();
      const result = await run(
        { kind: 'move', sources: [source], targetDir: join(dir, 'dst') },
        {
          trashDir: join(dir, 'trash'),
          beforeTrash: () => {
            rmSync(source);
            return Promise.resolve();
          },
        },
      );
      expect(result.items[0]?.status).toBe('failed');
      expect(readFileSync(target, 'utf8')).toBe('OLD');
      expect(readdirSync(join(dir, 'trash'))).toEqual([]);
    });
  });

  describe('on a small volume', () => {
    let volume: TestVolume;
    beforeAll(() => {
      volume = mountVolume({ caseSensitive: false, sizeMb: 24 });
    }, VOLUME_TIMEOUT_MS);
    afterAll(() => {
      volume.detach();
    }, VOLUME_TIMEOUT_MS);

    it('a full disk keeps the original', async () => {
      const target = join(volume.root, 'full');
      mkdirSync(target);
      writeFileSync(join(target, 'data.bin'), 'ORIGINAL');
      mkdirSync(join(dir, 'src'));
      renameSync(bigFile, join(dir, 'src', 'data.bin'));
      try {
        const result = await run(
          { kind: 'copy', sources: [join(dir, 'src', 'data.bin')], targetDir: target },
          { trashDir: join(volume.root, 'trash') },
        );
        expect(result.items[0]?.status).toBe('failed');
        expect(readFileSync(join(target, 'data.bin'), 'utf8')).toBe('ORIGINAL');
        expect(result.trash?.trashed).toEqual([]);
        expect(litter(target)).toEqual([]);
      } finally {
        renameSync(join(dir, 'src', 'data.bin'), bigFile);
        rmSync(target, { recursive: true, force: true });
      }
    });

    it('a Replace by a move from another volume keeps the source until the end', async () => {
      const target = join(volume.root, 'replaced');
      mkdirSync(target);
      writeFileSync(join(target, 'n.md'), 'OLD');
      const source = join(dir, 'n.md');
      writeFileSync(source, 'PRECIOUS');
      const seen: string[] = [];
      const result = await run(
        { kind: 'move', sources: [source], targetDir: target },
        {
          trashDir: join(volume.root, 'trash'),
          beforeTrash: () => {
            seen.push(readFileSync(source, 'utf8'));
            return Promise.resolve();
          },
        },
      );
      expect(seen).toEqual(['PRECIOUS']);
      expect(result.items[0]).toMatchObject({ status: 'done', replaced: true, restorable: true });
      expect(readFileSync(join(target, 'n.md'), 'utf8')).toBe('PRECIOUS');
      expect(existsSync(source)).toBe(false);
      expect(litter(target)).toEqual([]);
    });

    it('a move to another volume keeps what changed in the source meanwhile', async () => {
      const source = join(dir, 'tree');
      mkdirSync(join(source, 'sub'), { recursive: true });
      mkdirSync(join(source, 'done'));
      writeFileSync(join(source, 'same.txt'), 'same');
      writeFileSync(join(source, 'done', 'x.txt'), 'x');
      writeFileSync(join(source, 'sub', 'edited.txt'), 'before');
      const target = join(volume.root, 'changing');
      mkdirSync(target);
      let changed = false;
      const move = testHost().fs.rename(source, join(target, 'tree'), {
        onProgress: (progress) => {
          if (changed || progress.files < progress.totalFiles) return;
          changed = true;
          writeFileSync(join(source, 'sub', 'edited.txt'), 'edited by an agent');
          writeFileSync(join(source, 'sub', 'new.txt'), 'new');
        },
      });
      await expect(move).rejects.toMatchObject({ code: 'source-changed' });
      expect(readFileSync(join(target, 'tree', 'same.txt'), 'utf8')).toBe('same');
      expect(readdirSync(source)).toEqual(['sub']);
      expect(readFileSync(join(source, 'sub', 'edited.txt'), 'utf8')).toBe('edited by an agent');
      expect(readFileSync(join(source, 'sub', 'new.txt'), 'utf8')).toBe('new');
    });

    it('a state file that does not fit never replaces the good one', () => {
      const file = join(volume.root, 'state.json');
      writeFileSync(file, 'GOOD');
      expect(() => {
        writeFileAtomicSync(file, Buffer.alloc(64 * 1024 * 1024, 1));
      }).toThrow();
      expect(readFileSync(file, 'utf8')).toBe('GOOD');
    });

    it('a move to another volume, cancelled half-way, keeps the source and the original', async () => {
      const target = join(volume.root, 'moved');
      mkdirSync(target);
      writeFileSync(join(target, 'data.bin'), 'ORIGINAL');
      mkdirSync(join(dir, 'src'));
      renameSync(bigFile, join(dir, 'src', 'data.bin'));
      try {
        const result = await run(
          { kind: 'move', sources: [join(dir, 'src', 'data.bin')], targetDir: target },
          { trashDir: join(volume.root, 'trash'), abort: 'whileCopying' },
        );
        expect(result.items[0]?.status).toBe('cancelled');
        expect(readFileSync(join(target, 'data.bin'), 'utf8')).toBe('ORIGINAL');
        expect(readFileSync(join(dir, 'src', 'data.bin')).byteLength).toBe(BIG);
        expect(litter(target)).toEqual([]);
      } finally {
        renameSync(join(dir, 'src', 'data.bin'), bigFile);
        rmSync(target, { recursive: true, force: true });
      }
    });
  });
});

describe('identity, not strings, decides about the same item', () => {
  it('a symlinked parent: moving a file onto the link to its own folder does nothing', async () => {
    mkdirSync(join(dir, 'releases', 'v3'), { recursive: true });
    writeFileSync(join(dir, 'releases', 'v3', 'x.txt'), 'X');
    symlinkSync('releases/v3', join(dir, 'current'));
    const moved = await run(
      {
        kind: 'move',
        sources: [join(dir, 'releases', 'v3', 'x.txt')],
        targetDir: join(dir, 'current'),
      },
      { trashDir: join(dir, 'trash') },
    );
    expect(moved.questions).toEqual([]);
    expect(moved.items[0]?.status).toBe('skipped');
    expect(readFileSync(join(dir, 'releases', 'v3', 'x.txt'), 'utf8')).toBe('X');
    // Copying there keeps both, like copying into the same folder.
    const copied = await run(
      {
        kind: 'copy',
        sources: [join(dir, 'releases', 'v3', 'x.txt')],
        targetDir: join(dir, 'current'),
      },
      { trashDir: join(dir, 'trash') },
    );
    expect(copied.questions).toEqual([]);
    expect(copied.items[0]).toMatchObject({
      status: 'done',
      target: join(dir, 'current', 'x copy.txt'),
    });
    expect(readFileSync(join(dir, 'releases', 'v3', 'x.txt'), 'utf8')).toBe('X');
    expect(existsSync(join(dir, 'trash'))).toBe(false);
  });

  it('a folder cannot go into itself through a symlinked destination', async () => {
    mkdirSync(join(dir, 'a', 'sub'), { recursive: true });
    symlinkSync('a', join(dir, 'link'));
    const result = await run(
      { kind: 'move', sources: [join(dir, 'a')], targetDir: join(dir, 'link', 'sub') },
      { trashDir: join(dir, 'trash') },
    );
    expect(result.items[0]).toMatchObject({ status: 'failed', error: { code: 'intoItself' } });
    expect(existsSync(join(dir, 'a', 'sub'))).toBe(true);
  });

  it('Unicode normalisation: café (NFC) inside café (NFD) cannot replace its own parent', async () => {
    mkdirSync(join(dir, NFD, NFC), { recursive: true });
    writeFileSync(join(dir, NFD, 'other.txt'), 'O');
    const result = await run(
      { kind: 'move', sources: [join(dir, NFD, NFC)], targetDir: dir },
      { trashDir: join(dir, 'trash') },
    );
    expect(result.questions).toEqual([]);
    expect(result.items[0]).toMatchObject({ status: 'failed', error: { code: 'containsSource' } });
    expect(readFileSync(join(dir, NFD, 'other.txt'), 'utf8')).toBe('O');
  });

  describe('on a case-insensitive volume', () => {
    let volume: TestVolume;
    let root: string;
    beforeAll(() => {
      volume = volumeWith(true);
    }, VOLUME_TIMEOUT_MS);
    afterAll(() => {
      volume.detach();
    }, VOLUME_TIMEOUT_MS);
    beforeEach(() => {
      root = join(volume.root, `case-${Date.now()}`);
      mkdirSync(root);
    });
    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it('moving Docs/docs up next to Docs never offers to replace Docs', async () => {
      mkdirSync(join(root, 'Docs', 'docs'), { recursive: true });
      writeFileSync(join(root, 'Docs', 'docs', 'readme.md'), 'R');
      writeFileSync(join(root, 'Docs', 'other.md'), 'O');
      const result = await run(
        { kind: 'move', sources: [join(root, 'Docs', 'docs')], targetDir: root },
        { trashDir: join(root, 'trash') },
      );
      expect(result.questions).toEqual([]);
      expect(result.items[0]).toMatchObject({
        status: 'failed',
        error: { code: 'containsSource' },
      });
      expect(readFileSync(join(root, 'Docs', 'other.md'), 'utf8')).toBe('O');
      expect(readFileSync(join(root, 'Docs', 'docs', 'readme.md'), 'utf8')).toBe('R');
    });

    it('a folder named in another case is the same folder (move = nothing to do)', async () => {
      mkdirSync(join(root, 'Docs'));
      writeFileSync(join(root, 'Docs', 'x.txt'), 'X');
      const result = await run(
        { kind: 'move', sources: [join(root, 'Docs', 'x.txt')], targetDir: join(root, 'docs') },
        { trashDir: join(root, 'trash') },
      );
      expect(result.questions).toEqual([]);
      expect(result.items[0]?.status).toBe('skipped');
      expect(readFileSync(join(root, 'Docs', 'x.txt'), 'utf8')).toBe('X');
    });
  });

  describe('on a case-sensitive volume', () => {
    let volume: TestVolume;
    let root: string;
    beforeAll(() => {
      volume = volumeWith(false);
    }, VOLUME_TIMEOUT_MS);
    afterAll(() => {
      volume.detach();
    }, VOLUME_TIMEOUT_MS);
    beforeEach(() => {
      root = join(volume.root, `case-${Date.now()}`);
      mkdirSync(root);
    });
    afterEach(() => {
      rmSync(root, { recursive: true, force: true });
    });

    it('Docs and docs are different folders: no conflict, and a real one can be replaced', async () => {
      mkdirSync(join(root, 'Docs', 'docs'), { recursive: true });
      writeFileSync(join(root, 'Docs', 'docs', 'readme.md'), 'R');
      const moved = await run(
        { kind: 'move', sources: [join(root, 'Docs', 'docs')], targetDir: root },
        { trashDir: join(root, 'trash') },
      );
      expect(moved.questions).toEqual([]);
      expect(moved.items[0]).toMatchObject({ status: 'done', target: join(root, 'docs') });
      // Now a distinct "docs" exists at the top: moving another Docs/docs there is a conflict.
      mkdirSync(join(root, 'Docs', 'docs'));
      writeFileSync(join(root, 'Docs', 'docs', 'new.md'), 'N');
      const replaced = await run(
        { kind: 'move', sources: [join(root, 'Docs', 'docs')], targetDir: root },
        { trashDir: join(root, 'trash') },
      );
      expect(replaced.questions.map((q) => q.name)).toEqual(['docs']);
      expect(replaced.items[0]).toMatchObject({ status: 'done', replaced: true });
      expect(readdirSync(join(root, 'docs'))).toEqual(['new.md']);
      expect(existsSync(join(root, 'Docs'))).toBe(true);
    });
  });
});
