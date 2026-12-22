/**
 * Review finding #1 (path traversal through IPC): adversarial tests of the path-access model —
 * canonical paths in every IPC schema, explorer changes confined to the real workspace root,
 * download targets only from the download sheet, imports only of granted files, documents only
 * inside the root or granted, launchers only after a confirmation.
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileStat, Host, HostFs } from '@shared/host/types';
import { services } from '@shared/ipc/contract';
import * as v from '@shared/schema';
import { GrantStore } from '../../../src/main/services/access/grants';
import { mayRunCode } from '../../../src/main/services/access/launchable';
import { PathAccess, type AccessWorkspace } from '../../../src/main/services/access/pathAccess';
import { parseFileUrl } from '../../../src/main/services/documents/fileProtocol';
import { ExplorerService, type ExplorerDeps } from '../../../src/main/services/fs/explorerService';
import { RootWatchers } from '../../../src/main/services/fs/rootWatchers';
import { tempDir, testHost } from './helpers/host';

const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

let dir: string;
let root: string;
let other: string;
let outside: string;
let grants: GrantStore;
let access: PathAccess;
let service: ExplorerService;
let workspaces: AccessWorkspace[];
let picked: string | null;
let launches: string[];
let opened: string[];
let launchAnswer: boolean;
let clipboard: string[];
let written: string[][];
let conflictChoice: 'skip' | 'replace';

const host = testHost((path) => {
  const target = join(dir, 'Trash', basename(path));
  mkdirSync(join(dir, 'Trash'), { recursive: true });
  renameSync(path, target);
  return Promise.resolve(target);
});

beforeEach(() => {
  dir = tempDir('vt-access-');
  root = join(dir, 'Proj');
  other = join(dir, 'other-ws');
  outside = join(dir, 'outside');
  for (const folder of [root, other, outside, join(root, 'dst')]) mkdirSync(folder);
  writeFileSync(join(root, 'a.txt'), 'A');
  writeFileSync(join(other, 'o.txt'), 'O');
  writeFileSync(join(outside, 'victim.txt'), 'keep me');
  symlinkSync(outside, join(root, 'link'));
  workspaces = [
    { id: 'ws', kind: 'local', root },
    { id: 'ws2', kind: 'local', root: other },
  ];
  grants = new GrantStore(null, logger);
  access = new PathAccess({
    workspaces: () => workspaces,
    hostFor: () => host,
    localHostId: host.id,
    grants,
  });
  picked = null;
  launches = [];
  opened = [];
  launchAnswer = false;
  clipboard = [];
  written = [];
  conflictChoice = 'skip';
  const deps: ExplorerDeps = {
    hostFor: () => host,
    watchers: new RootWatchers(),
    access,
    localFs: host.fs,
    localTrash: true,
    pickFolder: () => Promise.resolve(picked),
    events: { changed: vi.fn(), root: vi.fn(), git: vi.fn(), progress: vi.fn() },
    askConflict: () => Promise.resolve({ choice: conflictChoice, all: false }),
    confirmDelete: () => Promise.resolve(true),
    confirmTrash: () => false,
    confirmLaunch: (name) => {
      launches.push(name);
      return Promise.resolve(launchAnswer);
    },
    openPath: (path) => {
      opened.push(path);
      return Promise.resolve();
    },
    startDrag: vi.fn(),
    writeClipboardFiles: (paths) => written.push([...paths]),
    readClipboardFiles: () => Promise.resolve(clipboard),
    loadState: () => undefined,
    saveState: vi.fn(),
    logger,
  };
  service = new ExplorerService(deps);
});

afterEach(() => {
  service.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const transfer = (
  kind: 'copy' | 'move' | 'duplicate' | 'import' | 'export',
  sources: string[],
  targetDir: string,
  move?: boolean,
) =>
  service.transfer({
    jobId: `j${Math.random().toString(36).slice(2)}`,
    workspaceId: 'ws',
    kind,
    sources,
    targetDir,
    ...(move !== undefined ? { move } : {}),
  });

describe('canonical paths', () => {
  it('rejects relative, NUL, empty, "." and ".." segments, accepts ordinary names', () => {
    const schema = v.canonicalPath();
    for (const bad of [
      '',
      'a',
      './a',
      '/a/../b',
      '/a/..',
      '/..',
      '/a/./b',
      '/a//b',
      '/a/',
      '//',
      '/a\0b',
    ])
      expect(v.parse(schema, bad).ok, bad).toBe(false);
    for (const good of ['/', '/a', '/a b/c.d', '/..a', '/a..', '/.hidden', '/a/...', '/ü/日本'])
      expect(v.parse(schema, good).ok, good).toBe(true);
  });

  it('is what every IPC path argument is validated with', () => {
    const traversal = '/Users/x/Proj/../../Library/LaunchAgents';
    const calls: [service: keyof typeof services, method: string, args: unknown[]][] = [
      ['explorer', 'list', ['ws', traversal, false]],
      ['explorer', 'create', ['ws', traversal, 'file']],
      ['explorer', 'rename', ['ws', traversal, 'x']],
      ['explorer', 'delete', ['ws', [traversal]]],
      ['explorer', 'restore', ['ws', [traversal]]],
      ['explorer', 'restoreReplaced', ['ws', [traversal]]],
      ['explorer', 'openDefault', ['ws', traversal]],
      ['explorer', 'startDrag', ['ws', [traversal]]],
      ['explorer', 'writeClipboardFiles', [[traversal]]],
      [
        'explorer',
        'transfer',
        [{ jobId: 'j', workspaceId: 'ws', kind: 'export', sources: ['/a'], targetDir: traversal }],
      ],
      [
        'explorer',
        'transfer',
        [{ jobId: 'j', workspaceId: 'ws', kind: 'copy', sources: [traversal], targetDir: '/a' }],
      ],
      ['documents', 'read', ['ws', traversal, { allowLarge: false }]],
      ['documents', 'write', ['ws', traversal, 'x', { encoding: 'utf8', bom: false, eol: 'lf' }]],
      ['documents', 'readBytes', ['ws', traversal]],
      ['documents', 'filesExist', ['ws', [traversal]]],
      ['documents', 'openLink', ['ws', traversal]],
      ['documents', 'head', ['ws', traversal]],
      ['documents', 'watch', [[{ workspaceId: 'ws', path: traversal }]]],
      ['documents', 'openWithDefaultApp', ['ws', traversal]],
      ['search', 'listFiles', ['ws', traversal]],
      ['workspaces', 'revealInFinder', [traversal]],
      ['workspaces', 'inspectFolder', [traversal]],
      ['ssh', 'folders', ['host', traversal]],
      ['ssh', 'inspect', ['host', traversal]],
      ['sessions', 'open', [{ id: 's', workspaceId: 'ws', cwd: traversal, cols: 80, rows: 24 }]],
    ];
    for (const [name, method, args] of calls) {
      const definition = (services[name].methods as Record<string, { args: v.Schema<unknown> }>)[
        method
      ];
      expect(definition, `${name}.${method}`).toBeDefined();
      expect(v.parse(definition?.args as v.Schema<unknown>, args).ok, `${name}.${method}`).toBe(
        false,
      );
    }
  });

  it('no IPC service schema uses the lenient absolutePath()', () => {
    const folder = join(__dirname, '../../../src/shared/ipc/services');
    for (const file of readdirSync(folder))
      expect(readFileSync(join(folder, file), 'utf8'), file).not.toContain('absolutePath(');
  });

  it('the image protocol refuses non-canonical paths', () => {
    expect(parseFileUrl('vterm-file://ws/Users/x/a.png')).not.toBeNull();
    // An encoded "/" must not smuggle a ".." segment past the URL parser.
    expect(parseFileUrl('vterm-file://ws/Users/x/..%2Fy/a.png')).toBeNull();
    expect(parseFileUrl('vterm-file://ws/Users/x//a.png')).toBeNull();
  });
});

describe('explorer confinement', () => {
  it('refuses ".." traversal even when called directly (no schema in between)', async () => {
    // (Template strings: path.join would normalise the ".." away.)
    const victim = `${root}/../outside/victim.txt`;
    await expect(service.delete('ws', [victim])).rejects.toMatchObject({
      code: 'invalid-arguments',
    });
    await expect(service.create('ws', `${root}/../x`, 'file')).rejects.toMatchObject({
      code: 'invalid-arguments',
    });
    await expect(service.list('ws', `${root}/..`, 'none')).rejects.toMatchObject({
      code: 'invalid-arguments',
    });
    await expect(
      transfer('import', [`${root}/../outside/victim.txt`], root, true),
    ).rejects.toMatchObject({
      code: 'invalid-arguments',
    });
    await expect(service.rename('ws', victim, 'y')).rejects.toMatchObject({
      code: 'invalid-arguments',
    });
    await expect(transfer('copy', [join(root, 'a.txt')], `${root}/../outside`)).rejects.toThrow();
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('keep me');
    expect(existsSync(join(outside, 'a.txt'))).toBe(false);
  });

  it('browses through a symlink that leaves the root but never changes anything through it', async () => {
    // Reading through the link is fine (it is part of the workspace as the user sees it).
    const listing = await service.list('ws', join(root, 'link'), 'none');
    expect(listing.entries.map((entry) => entry.name)).toEqual(['victim.txt']);
    // Changing through it is not.
    const through = join(root, 'link', 'victim.txt');
    await expect(service.create('ws', join(root, 'link', 'new'), 'file')).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    await expect(service.rename('ws', through, 'renamed')).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    await expect(service.delete('ws', [through])).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    await expect(transfer('move', [through], join(root, 'dst'))).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    await expect(transfer('copy', [join(root, 'a.txt')], join(root, 'link'))).rejects.toMatchObject(
      { code: 'outside-workspace' },
    );
    await expect(transfer('duplicate', [through], join(root, 'link'))).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    expect(readdirSync(outside)).toEqual(['victim.txt']);
    // Copying *from* the linked folder into the workspace is a read: allowed.
    const copied = await transfer('copy', [through], join(root, 'dst'));
    expect(copied.items.every((item) => item.error === undefined)).toBe(true);
    expect(readFileSync(join(root, 'dst', 'victim.txt'), 'utf8')).toBe('keep me');
    // The link itself is an entry of the workspace: removing it leaves the target alone.
    const removed = await service.delete('ws', [join(root, 'link')]);
    expect(removed.items).toEqual([{ path: join(root, 'link'), restorable: true }]);
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('keep me');
  });

  it('a link to the parent folder cannot be used to write next to the workspace', async () => {
    symlinkSync('..', join(root, 'up'));
    await expect(service.create('ws', join(root, 'up', 'planted'), 'file')).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    expect(existsSync(join(dir, 'planted'))).toBe(false);
  });

  it('case tricks: another spelling of the root is not inside it; real paths compare exactly', async () => {
    const lower = join(dir, 'proj', 'a.txt');
    await expect(service.list('ws', join(dir, 'proj'), 'none')).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    await expect(service.delete('ws', [lower])).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('A');
    const caseInsensitive = existsSync(join(dir, 'PROJ'));
    if (caseInsensitive) {
      // A link inside the root that names the root in another case still points inside it.
      mkdirSync(join(root, 'sub'));
      symlinkSync(join(dir, 'PROJ', 'sub'), join(root, 'sub-link'));
      await service.create('ws', join(root, 'sub-link', 'made.txt'), 'file');
      expect(existsSync(join(root, 'sub', 'made.txt'))).toBe(true);
    }
  });

  it('downloads only go to the folder just picked in the download sheet, once', async () => {
    const downloads = join(dir, 'Downloads');
    mkdirSync(downloads);
    await expect(transfer('export', [join(root, 'a.txt')], downloads)).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    picked = downloads;
    expect(await service.pickDownloadFolder()).toBe(downloads);
    await expect(
      transfer('export', [join(root, 'a.txt')], join(dir, 'LaunchAgents')),
    ).rejects.toMatchObject({ code: 'outside-workspace' });
    picked = downloads;
    await service.pickDownloadFolder();
    const done = await transfer('export', [join(root, 'a.txt')], downloads);
    expect(done.items.every((item) => item.error === undefined)).toBe(true);
    expect(readFileSync(join(downloads, 'a.txt'), 'utf8')).toBe('A');
    // Used up: a second job needs a new pick.
    await expect(transfer('export', [join(root, 'a.txt')], downloads)).rejects.toMatchObject({
      code: 'outside-workspace',
    });
  });

  it('imports only granted files or entries of another local workspace', async () => {
    const loose = join(outside, 'victim.txt');
    await expect(transfer('import', [loose], join(root, 'dst'), true)).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    expect(existsSync(loose)).toBe(true);
    // Another local workspace's entry (in-app drag between workspaces).
    await transfer('import', [join(other, 'o.txt')], join(root, 'dst'));
    expect(readFileSync(join(root, 'dst', 'o.txt'), 'utf8')).toBe('O');
    // Copied in Finder: reading the clipboard grants it.
    clipboard = [loose, 'relative', `${outside}/`];
    expect(await service.readClipboardFiles()).toEqual([loose, outside]);
    await transfer('import', [loose], join(root, 'dst'), true);
    expect(existsSync(loose)).toBe(false);
    expect(readFileSync(join(root, 'dst', 'victim.txt'), 'utf8')).toBe('keep me');
  });

  it('moving in from another workspace never removes through its symlinked folder (round 2 low)', async () => {
    symlinkSync(outside, join(other, 'ext'));
    const through = join(other, 'ext', 'victim.txt');
    await expect(transfer('import', [through], join(root, 'dst'), true)).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    expect(readFileSync(join(outside, 'victim.txt'), 'utf8')).toBe('keep me');
    // Copying from there is a read: still fine.
    await transfer('import', [through], join(root, 'dst'));
    expect(readFileSync(join(root, 'dst', 'victim.txt'), 'utf8')).toBe('keep me');
    // A real entry of the other workspace can be moved.
    await transfer('import', [join(other, 'o.txt')], join(root, 'dst'), true);
    expect(existsSync(join(other, 'o.txt'))).toBe(false);
  });

  it('Undo of a Replace never writes through a folder swapped for a link since', async () => {
    writeFileSync(join(root, 'dst', 'a.txt'), 'old A');
    conflictChoice = 'replace';
    const done = await transfer('copy', [join(root, 'a.txt')], join(root, 'dst'));
    expect(done.items[0]).toMatchObject({ status: 'done', replaced: true, restorable: true });
    // The folder that held the replaced file now points outside the workspace.
    rmSync(join(root, 'dst'), { recursive: true });
    symlinkSync(outside, join(root, 'dst'));
    await expect(service.restoreReplaced('ws', [join(root, 'dst', 'a.txt')])).rejects.toMatchObject(
      { code: 'outside-workspace' },
    );
    expect(readdirSync(outside)).toEqual(['victim.txt']);
  });

  it('puts only workspace entries on the Finder clipboard (no grant laundering)', () => {
    service.writeClipboardFiles([join(root, 'a.txt'), join(outside, 'victim.txt')]);
    expect(written).toEqual([[join(root, 'a.txt')]]);
  });

  it('asks before opening something that may run code with its default app', async () => {
    writeFileSync(join(root, 'notes.txt'), 'x');
    writeFileSync(join(root, 'run.command'), '#!/bin/sh\n');
    writeFileSync(join(root, 'tool'), '#!/bin/sh\n');
    chmodSync(join(root, 'tool'), 0o755);
    await service.openDefault('ws', join(root, 'notes.txt'));
    expect(launches).toEqual([]);
    await service.openDefault('ws', join(root, 'run.command'));
    await service.openDefault('ws', join(root, 'tool'));
    expect(launches).toEqual(['run.command', 'tool']);
    expect(opened).toEqual([join(root, 'notes.txt')]);
    launchAnswer = true;
    await service.openDefault('ws', join(root, 'run.command'));
    expect(opened).toEqual([join(root, 'notes.txt'), join(root, 'run.command')]);
  });

  it('classifies what a symlink resolves to, bundles, aliases and doubtful folders (round 2 H3)', async () => {
    // Harmless-looking names that resolve to launchers.
    mkdirSync(join(root, 'payload.app', 'Contents', 'MacOS'), { recursive: true });
    symlinkSync(join(root, 'payload.app'), join(root, 'guide.pdf'));
    writeFileSync(join(root, 'x.terminal'), '<plist/>');
    symlinkSync(join(root, 'x.terminal'), join(root, 'notes.md'));
    writeFileSync(join(root, 'evil-script'), '#!/bin/sh\n');
    chmodSync(join(root, 'evil-script'), 0o755);
    symlinkSync(join(root, 'evil-script'), join(root, 'readme.txt'));
    // A bundle without a telling extension, and a Finder alias (bookmark data) named like a doc.
    mkdirSync(join(root, 'Folder', 'Contents'), { recursive: true });
    writeFileSync(join(root, 'Folder', 'Contents', 'Info.plist'), '<plist/>');
    writeFileSync(join(root, 'report.txt'), Buffer.concat([Buffer.from('book'), Buffer.alloc(60)]));
    // Plain things stay one click.
    mkdirSync(join(root, 'plain-folder'));
    writeFileSync(join(root, 'doc.txt'), 'text');
    symlinkSync(join(root, 'doc.txt'), join(root, 'doc-link.txt'));
    for (const name of [
      'guide.pdf',
      'notes.md',
      'readme.txt',
      'Folder',
      'report.txt',
      'plain-folder',
      'doc-link.txt',
    ])
      await service.openDefault('ws', join(root, name));
    expect(launches).toEqual(['guide.pdf', 'notes.md', 'readme.txt', 'Folder', 'report.txt']);
    expect(opened).toEqual([join(root, 'plain-folder'), join(root, 'doc-link.txt')]);
  });
});

describe('documents and grants', () => {
  it('reads inside the root (also through links), elsewhere only with a grant', () => {
    expect(access.isReadable('ws', join(root, 'a.txt'))).toBe(true);
    expect(access.isReadable('ws', join(root, 'link', 'victim.txt'))).toBe(true);
    expect(access.isReadable('ws', join(outside, 'victim.txt'))).toBe(false);
    expect(access.isReadable('ws', `${root}/../outside/victim.txt`)).toBe(false);
    expect(() => {
      access.readable('ws', join(outside, 'victim.txt'));
    }).toThrow(expect.objectContaining({ code: 'outside-workspace' }) as Error);
    access.grantLocal(join(outside, 'victim.txt'));
    expect(access.isReadable('ws', join(outside, 'victim.txt'))).toBe(true);
    // A grant is for that file only, not its folder or siblings…
    expect(access.isReadable('ws', join(outside, 'other.txt'))).toBe(false);
    expect(access.isReadable('ws', outside)).toBe(false);
    // …and a granted text file exposes no images around it (round 2: it exposed the subtree).
    expect(access.isImageReadable('ws', join(outside, 'img', 'a.png'))).toBe(false);
    expect(access.isImageReadable('ws', join(outside, 'a.png'))).toBe(false);
    // A granted markdown file may show images next to it and a few folders below, no further.
    access.grantLocal(join(outside, 'README.md'));
    expect(access.isImageReadable('ws', join(outside, 'a.png'))).toBe(true);
    expect(access.isImageReadable('ws', join(outside, 'docs', 'img', 'a.png'))).toBe(true);
    expect(access.isImageReadable('ws', join(outside, 'a', 'b', 'c', 'd', 'e.png'))).toBe(false);
    expect(access.isImageReadable('ws', join(dir, 'b.png'))).toBe(false);
  });

  it('a ⌘-clicked terminal link is granted only when it is an existing regular file', async () => {
    expect(await access.grantLink('ws', join(outside, 'victim.txt'))).toBe(true);
    expect(access.isReadable('ws', join(outside, 'victim.txt'))).toBe(true);
    expect(await access.grantLink('ws', outside)).toBe(false);
    expect(await access.grantLink('ws', join(outside, 'missing.txt'))).toBe(false);
    expect(access.isReadable('ws', join(outside, 'missing.txt'))).toBe(false);
    await expect(access.grantLink('ws', `${outside}/../x`)).rejects.toMatchObject({
      code: 'invalid-arguments',
    });
  });

  it('grants persist (written by main only), are bounded, and garbage is ignored', () => {
    const file = join(dir, 'grants.json');
    const store = new GrantStore(file, logger, 3);
    for (const name of ['a', 'b', 'c', 'd']) store.grant('local', `/x/${name}`);
    store.grant('local', '/x/../etc/passwd');
    store.flushSync();
    const loaded = new GrantStore(file, logger, 3);
    loaded.load();
    expect(['a', 'b', 'c', 'd'].map((name) => loaded.has('local', `/x/${name}`))).toEqual([
      false,
      true,
      true,
      true,
    ]);
    expect(loaded.has('local', '/x/../etc/passwd')).toBe(false);
    writeFileSync(
      file,
      JSON.stringify({ version: 1, grants: [{ host: 'local', path: '/a/../b' }, { host: 1 }] }),
    );
    const tampered = new GrantStore(file, logger);
    tampered.load();
    expect(tampered.has('local', '/a/../b')).toBe(false);
    writeFileSync(file, 'not json');
    expect(() => {
      new GrantStore(file, logger).load();
    }).not.toThrow();
  });
});

describe('terminal-only ("Recovered sessions") workspaces', () => {
  it('derive no folder at all: nothing is inside them, only granted files are readable', async () => {
    // Version 1 rooted this workspace at the home folder (here: the folder holding everything).
    workspaces.push({ id: 'rec', kind: 'sessions' }, { id: 'legacy', kind: 'sessions', root: dir });
    for (const id of ['rec', 'legacy']) {
      expect(() => access.rootOf(id)).toThrow(expect.objectContaining({ code: 'no-folder' }));
      expect(() => access.inside(id, join(root, 'a.txt'))).toThrow(
        expect.objectContaining({ code: 'no-folder' }),
      );
      expect(access.isReadable(id, join(root, 'a.txt'))).toBe(false);
      expect(access.isImageReadable(id, join(root, 'b.png'))).toBe(false);
      await expect(access.writableEntry(id, join(outside, 'victim.txt'))).rejects.toMatchObject({
        code: 'no-folder',
      });
    }
    // Finder reveals and imports only know the real local workspaces.
    expect(access.isLocalKnown(join(dir, 'Trash'))).toBe(false);
    expect(() => {
      access.importable(join(outside, 'victim.txt'));
    }).toThrow(expect.objectContaining({ code: 'outside-workspace' }));
    // A ⌘-clicked file in one of its terminals is granted like any file outside a root.
    expect(await access.grantLink('rec', join(outside, 'victim.txt'))).toBe(true);
    expect(access.isReadable('rec', join(outside, 'victim.txt'))).toBe(true);
    // The explorer service refuses everything for it.
    await expect(service.list('rec', root, 'none')).rejects.toMatchObject({ code: 'no-folder' });
  });
});

describe('remote (POSIX) roots', () => {
  /** A fake remote host: only realpath/stat, with one link that points to /etc. */
  function remoteHost(): Host {
    const real = (path: string): string =>
      path === '/home/u/proj/etc-link' || path.startsWith('/home/u/proj/etc-link/')
        ? path.replace('/home/u/proj/etc-link', '/etc')
        : path;
    const stat: FileStat = { type: 'directory', size: 0, mtimeMs: 0, mode: 0o755 };
    const fs = {
      realpath: (path: string) => Promise.resolve(real(path)),
      stat: () => Promise.resolve(stat),
    } as unknown as HostFs;
    return { id: 'ssh:u@h:22', kind: 'ssh', fs } as unknown as Host;
  }

  it('applies the same rules to remote paths with the remote realpath', async () => {
    const remote = new PathAccess({
      workspaces: () => [{ id: 'r', kind: 'ssh', root: '/home/u/proj' }],
      hostFor: remoteHost,
      localHostId: 'local',
      grants,
    });
    await remote.writableDirectory('r', '/home/u/proj/src');
    await expect(remote.writableDirectory('r', '/home/u/proj/etc-link')).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    await expect(remote.writableEntry('r', '/home/u/proj/etc-link/passwd')).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    await expect(remote.writableEntry('r', '/home/u/proj')).rejects.toMatchObject({
      code: 'outside-workspace',
    });
    expect(() => remote.inside('r', '/home/u/proj2/x')).toThrow(/not inside/);
    expect(() => remote.inside('r', '/home/u/proj/../.ssh/id_rsa')).toThrow(/"\.\."/);
    expect(remote.isReadable('r', '/home/u/proj/etc-link/passwd')).toBe(true);
    // Remote grants are per host: a local grant of the same path does not count.
    access.grantLocal('/home/u/notes.txt');
    expect(remote.isReadable('r', '/home/u/notes.txt')).toBe(false);
    // A remote root is never a local folder (no Finder clipboard, no reveal).
    expect(remote.isLocalKnown('/home/u/proj/src')).toBe(false);
  });
});

describe('launchers', () => {
  const file = (mode: number): FileStat => ({ type: 'file', size: 1, mtimeMs: 0, mode });
  it('recognises bundles, scripts, launchers and executables', () => {
    for (const name of ['/a/x.command', '/a/X.APP', '/a/y.webloc', '/a/z.pkg', '/a/w.terminal'])
      expect(mayRunCode(name, file(0o644)), name).toBe(true);
    expect(mayRunCode('/a/tool', file(0o755))).toBe(true);
    expect(mayRunCode('/a/readme.md', file(0o644))).toBe(false);
    expect(mayRunCode('/a/photo.png', file(0o644))).toBe(false);
  });
});
