import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExplorerState } from '@shared/explorer/state';
import type { TransferResult } from '@shared/explorer/types';
import { ExplorerService, type ExplorerDeps } from '../../../src/main/services/fs/explorerService';
import {
  filenamesPlist,
  parseFilenamesPlist,
  parseUriList,
} from '../../../src/main/services/fs/clipboardFiles';
import { RootWatchers } from '../../../src/main/services/fs/rootWatchers';
import { GrantStore } from '../../../src/main/services/access/grants';
import { PathAccess } from '../../../src/main/services/access/pathAccess';
import type { ConflictChoice } from '../../../src/main/services/fs/transfer';
import { tempDir, testHost } from './helpers/host';

let trashed: string[] = [];
/** The fake Trash moves items into `<dir>/Trash` (numbered) and says where they went. */
const host = testHost((path) => {
  trashed.push(path);
  const target = join(dir, 'Trash', `${trashed.length}-${basename(path)}`);
  mkdirSync(join(dir, 'Trash'), { recursive: true });
  renameSync(path, target);
  return Promise.resolve(target);
});
let dir: string;
let root: string;
let saved: ExplorerState[];
let confirmAnswer: boolean;
let confirmTrash: boolean;
let conflictChoice: ConflictChoice;
let stored: unknown;
let service: ExplorerService;

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

beforeEach(() => {
  dir = tempDir('vt-service-');
  root = join(dir, 'ws');
  mkdirSync(root);
  writeFileSync(join(root, 'a.txt'), 'A');
  saved = [];
  confirmAnswer = true;
  confirmTrash = false;
  conflictChoice = 'skip';
  trashed = [];
  stored = undefined;
  const deps: ExplorerDeps = {
    hostFor: () => host,
    watchers: new RootWatchers(),
    access: new PathAccess({
      workspaces: () => [{ id: 'ws', kind: 'local', root }],
      hostFor: () => host,
      localHostId: host.id,
      grants: new GrantStore(null, logger),
    }),
    localFs: host.fs,
    localTrash: true,
    pickFolder: () => Promise.resolve(null),
    events: { changed: vi.fn(), root: vi.fn(), git: vi.fn(), progress: vi.fn() },
    askConflict: () => Promise.resolve({ choice: conflictChoice, all: false }),
    confirmDelete: () => Promise.resolve(confirmAnswer),
    confirmTrash: () => confirmTrash,
    confirmLaunch: () => Promise.resolve(false),
    openPath: () => Promise.resolve(),
    startDrag: vi.fn(),
    writeClipboardFiles: vi.fn(),
    readClipboardFiles: () => Promise.resolve(['/a', 'relative']),
    loadState: () => stored,
    saveState: (state) => saved.push(state),
    logger,
  };
  service = new ExplorerService(deps);
});

afterEach(() => {
  service.dispose();
  rmSync(dir, { recursive: true, force: true });
});

describe('ExplorerService', () => {
  it('refuses every path outside the workspace root', async () => {
    const outside = join(dir, 'elsewhere');
    await expect(service.list('ws', outside, 'none')).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    await expect(service.create('ws', join(outside, 'x'), 'file')).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    await expect(service.rename('ws', `${root}-sibling`, 'x')).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    await expect(service.delete('ws', [root])).rejects.toMatchObject({ code: 'outside-workspace' });
    await expect(
      service.transfer({
        jobId: 'j',
        workspaceId: 'ws',
        kind: 'move',
        sources: [join(dir, 'x')],
        targetDir: root,
      }),
    ).rejects.toMatchObject({ code: 'outside-workspace' });
    expect(() => {
      service.startDrag('ws', [join(dir, 'x')]);
    }).toThrow(/not inside/);
  });

  it('creates files and folders and validates names', async () => {
    await service.create('ws', join(root, 'new.txt'), 'file');
    await service.create('ws', join(root, 'folder'), 'directory');
    expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('');
    expect(existsSync(join(root, 'folder'))).toBe(true);
    await expect(service.create('ws', join(root, 'new.txt'), 'file')).rejects.toMatchObject({
      code: 'exists',
    });
    await expect(service.create('ws', `${root}/..`, 'directory')).rejects.toMatchObject({
      code: 'invalid-name',
    });
  });

  it('renames in place and rejects bad names and existing targets', async () => {
    expect(await service.rename('ws', join(root, 'a.txt'), 'b.txt')).toBe(join(root, 'b.txt'));
    await expect(service.rename('ws', join(root, 'b.txt'), 'x/y')).rejects.toMatchObject({
      code: 'invalid-name',
    });
    writeFileSync(join(root, 'c.txt'), 'C');
    await expect(service.rename('ws', join(root, 'b.txt'), 'c.txt')).rejects.toMatchObject({
      code: 'exists',
    });
    await expect(service.rename('ws', root, 'x')).rejects.toMatchObject({
      code: 'invalid-arguments',
    });
  });

  it('moves to the Trash without asking by default, asking when configured', async () => {
    const result = await service.delete('ws', [join(root, 'a.txt'), join(root, 'missing')]);
    // A missing path never reaches the Trash: Host.trash reports it as not-found first.
    expect(trashed).toEqual([join(root, 'a.txt')]);
    expect(result.items[0]).toEqual({ path: join(root, 'a.txt'), restorable: true });
    expect(result.items[1]?.error?.code).toBe('not-found');
    writeFileSync(join(root, 'b.txt'), 'B');
    confirmTrash = true;
    confirmAnswer = false;
    expect(await service.delete('ws', [join(root, 'b.txt')])).toEqual({
      cancelled: true,
      items: [],
    });
    expect(existsSync(join(root, 'b.txt'))).toBe(true);
  });

  it('puts trashed items back (Undo) without overwriting, only those it trashed', async () => {
    mkdirSync(join(root, 'folder'));
    writeFileSync(join(root, 'folder', 'inner.txt'), 'I');
    await service.delete('ws', [join(root, 'a.txt'), join(root, 'folder')]);
    expect(existsSync(join(root, 'folder'))).toBe(false);
    // Something new took the file's place meanwhile: it stays, the folder comes back.
    writeFileSync(join(root, 'a.txt'), 'new');
    const items = await service.restore('ws', [join(root, 'a.txt'), join(root, 'folder')]);
    expect(items[0]?.error?.code).toBe('exists');
    expect(items[1]).toEqual({ path: join(root, 'folder') });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('new');
    expect(readFileSync(join(root, 'folder', 'inner.txt'), 'utf8')).toBe('I');
    // Restored once only; never-trashed paths and paths outside the root are refused.
    expect((await service.restore('ws', [join(root, 'folder')]))[0]?.error?.code).toBe('not-found');
    expect((await service.restore('ws', [join(root, 'other')]))[0]?.error?.code).toBe('not-found');
    await expect(service.restore('ws', [join(dir, 'Trash', '1-a.txt')])).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    // The first trashed a.txt is still in the Trash and can come back once the place is free.
    rmSync(join(root, 'a.txt'));
    expect(await service.restore('ws', [join(root, 'a.txt')])).toEqual([
      { path: join(root, 'a.txt') },
    ]);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('A');
  });

  it('Undo of a Replace puts the replaced item back and the replacement in the Trash', async () => {
    mkdirSync(join(root, 'src'));
    writeFileSync(join(root, 'src', 'a.txt'), 'NEW');
    conflictChoice = 'replace';
    const copied = await service.transfer({
      jobId: 'j1',
      workspaceId: 'ws',
      kind: 'copy',
      sources: [join(root, 'src', 'a.txt')],
      targetDir: root,
    });
    expect(copied.items[0]).toMatchObject({ status: 'done', replaced: true, restorable: true });
    expect(trashed).toEqual([join(root, 'a.txt')]);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('NEW');
    expect(await service.restoreReplaced('ws', [join(root, 'a.txt')])).toEqual([
      { path: join(root, 'a.txt') },
    ]);
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('A');
    expect(readFileSync(join(dir, 'Trash', '2-a.txt'), 'utf8')).toBe('NEW');
    // Once only; a plain delete is no replaced item; outside the root is refused.
    expect((await service.restoreReplaced('ws', [join(root, 'a.txt')]))[0]?.error?.code).toBe(
      'not-found',
    );
    await service.delete('ws', [join(root, 'src', 'a.txt')]);
    expect(
      (await service.restoreReplaced('ws', [join(root, 'src', 'a.txt')]))[0]?.error?.code,
    ).toBe('not-found');
    await expect(service.restoreReplaced('ws', [join(dir, 'x')])).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    // A move that replaced: Undo moves the item back first, the place is then free.
    writeFileSync(join(root, 'b.txt'), 'OLD B');
    mkdirSync(join(root, 'dst'));
    writeFileSync(join(root, 'dst', 'b.txt'), 'DST B');
    await service.transfer({
      jobId: 'j2',
      workspaceId: 'ws',
      kind: 'move',
      sources: [join(root, 'dst', 'b.txt')],
      targetDir: root,
    });
    renameSync(join(root, 'b.txt'), join(root, 'dst', 'b.txt'));
    expect(await service.restoreReplaced('ws', [join(root, 'b.txt')])).toEqual([
      { path: join(root, 'b.txt') },
    ]);
    expect(readFileSync(join(root, 'b.txt'), 'utf8')).toBe('OLD B');
    expect(readFileSync(join(root, 'dst', 'b.txt'), 'utf8')).toBe('DST B');
  });

  it('cancels a running transfer', async () => {
    for (let i = 0; i < 50; i += 1) writeFileSync(join(root, `f${i}`), 'x');
    mkdirSync(join(root, 'dst'));
    const pending = service.transfer({
      jobId: 'job1',
      workspaceId: 'ws',
      kind: 'copy',
      sources: Array.from({ length: 50 }, (_, i) => join(root, `f${i}`)),
      targetDir: join(root, 'dst'),
    });
    service.cancel('job1');
    expect((await pending).cancelled).toBe(true);
  });

  it('loads and saves its state, falling back to defaults on garbage', () => {
    expect(service.loadState()).toEqual({ workspaces: {} });
    stored = { workspaces: { ws: { expanded: ['/a'] } } };
    expect(service.loadState()).toEqual(stored);
    stored = { workspaces: { ws: { expanded: 'nope' } } };
    expect(service.loadState()).toEqual({ workspaces: {} });
    // Folders saved by older versions in a non-canonical spelling come back canonical.
    stored = { workspaces: { ws: { expanded: ['/a/', '/a/b/../b', '/a/b', '/srv//x/.'] } } };
    expect(service.loadState()).toEqual({
      workspaces: { ws: { expanded: ['/a', '/a/b', '/srv/x'] } },
    });
    service.saveState({ workspaces: { ws: { expanded: [join(root, 'x')] } } });
    service.saveState({ workspaces: { 'bad id!': { expanded: [] } } });
    expect(saved).toEqual([{ workspaces: { ws: { expanded: [join(root, 'x')] } } }]);
  });

  it('only returns absolute clipboard paths', async () => {
    expect(await service.readClipboardFiles()).toEqual(['/a']);
  });
});

describe('Finder clipboard formats', () => {
  it('round-trips paths with XML special characters through the property list', () => {
    const paths = ['/tmp/a & b <c>.txt', '/tmp/"quoted"', '/tmp/ünï/日本'];
    expect(parseFilenamesPlist(filenamesPlist(paths))).toEqual(paths);
  });

  it('reads file URLs from a uri-list', () => {
    expect(
      parseUriList('# comment\r\nfile:///tmp/a%20b.txt\r\nhttps://example.invalid/x\n'),
    ).toEqual(['/tmp/a b.txt']);
  });
});

describe('quitting while a transfer runs', () => {
  it('stopAll waits until the transfer has rolled back and lets none start afterwards', async () => {
    writeFileSync(join(root, 'big.bin'), Buffer.alloc(32 * 1024 * 1024, 1));
    mkdirSync(join(root, 'dst'));
    const start = async (jobId: string): Promise<TransferResult> =>
      service.transfer({
        jobId,
        workspaceId: 'ws',
        kind: 'copy',
        sources: [join(root, 'big.bin')],
        targetDir: join(root, 'dst'),
      });
    let finished = false;
    const running = start('one').finally(() => {
      finished = true;
    });
    expect(service.runningJobs()).toBe(1);
    await service.stopAll();
    expect(service.runningJobs()).toBe(0);
    expect((await running).items[0]?.status).toBe('cancelled');
    expect(finished).toBe(true);
    expect(readdirSync(join(root, 'dst'))).toEqual([]);
    expect((await start('two')).items[0]?.status).toBe('cancelled');
    expect(readdirSync(join(root, 'dst'))).toEqual([]);
  });

  it('stopAll does not wait for ever', async () => {
    conflictChoice = 'skip';
    const stuck = vi.spyOn(host.fs, 'copy').mockReturnValue(new Promise(() => undefined));
    mkdirSync(join(root, 'dst'));
    void service.transfer({
      jobId: 'stuck',
      workspaceId: 'ws',
      kind: 'copy',
      sources: [join(root, 'a.txt')],
      targetDir: join(root, 'dst'),
    });
    await vi.waitFor(() => {
      expect(stuck).toHaveBeenCalled();
    });
    const started = performance.now();
    await service.stopAll(50);
    expect(performance.now() - started).toBeLessThan(5000);
    stuck.mockRestore();
  });
});
