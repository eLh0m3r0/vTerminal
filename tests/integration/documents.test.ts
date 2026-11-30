/**
 * Main-process document and search services against real files: atomic saves (mode, symlinks),
 * change notification feeding the external-change state machine, hot-exit backups, git HEAD
 * contents and ripgrep search / file listing with the bundled binary.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LARGE_FILE_BYTES } from '@shared/documents/files';
import { observeDisk, type SyncState } from '@shared/documents/sync';
import { HostError, type Host } from '@shared/host/types';
import type { SearchFileResult, SearchQuery, SearchSummary } from '@shared/ipc/services/search';
import { DocumentService } from '../../src/main/services/documents/documentService';
import { RootWatchers } from '../../src/main/services/fs/rootWatchers';
import { helperEnv, LocalHost } from '../../src/main/services/hosts/localHost';
import { bundledRgPath } from '../../src/main/services/search/ripgrep';
import { SearchService } from '../../src/main/services/search/searchService';
import type { Logger } from '../../src/main/log';
import { loadNative } from '../../src/daemon/native';
import { NATIVE_PATH, waitFor } from './helpers/daemon';

const logger: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const watchers = new RootWatchers();
const native = loadNative(NATIVE_PATH);

const host = new LocalHost({
  launcher: { create: () => Promise.reject(new Error('no terminals in this test')) },
  terminalConfig: () => ({ shell: '', shellIntegration: false }),
  integrationDir: '/nonexistent',
  loginShell: '/bin/zsh',
  fileMetadata: () => native,
  baseEnv: () => process.env,
  envOptions: {
    appVersion: 'test',
    fallbackLocale: 'en_US.UTF-8',
    defaults: { HOME: '/', USER: 'test', SHELL: '/bin/zsh', PATH: '/usr/bin:/bin' },
  },
});

let dir: string;
let changes: string[];
let service: DocumentService;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vterm-docs-')));
  changes = [];
  service = new DocumentService({
    hostFor: () => host,
    backupsDir: join(dir, 'home', 'backups'),
    logger,
    emitChanged: (_hostId, path) => changes.push(path),
  });
});

afterEach(() => {
  service.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const WS = 'ws1';

describe('reading', () => {
  it('reads text with its format and classifies other files', async () => {
    writeFileSync(join(dir, 'a.txt'), 'one\r\ntwo\r\n');
    writeFileSync(join(dir, 'bin'), Buffer.from([0, 1, 2, 3]));
    mkdirSync(join(dir, 'sub'));
    const text = await service.read(WS, join(dir, 'a.txt'), false);
    expect(text).toMatchObject({ kind: 'text', text: 'one\ntwo\n', eol: 'crlf', encoding: 'utf8' });
    expect(await service.read(WS, join(dir, 'bin'), false)).toMatchObject({
      kind: 'binary',
      size: 4,
    });
    expect(await service.read(WS, join(dir, 'sub'), false)).toMatchObject({ kind: 'directory' });
    expect(await service.read(WS, join(dir, 'nope'), false)).toMatchObject({ kind: 'missing' });
  });

  it('asks before reading large files', async () => {
    const big = join(dir, 'big.log');
    writeFileSync(big, Buffer.alloc(LARGE_FILE_BYTES + 10, 'a'));
    expect(await service.read(WS, big, false)).toMatchObject({ kind: 'large' });
    const allowed = await service.read(WS, big, true);
    expect(allowed.kind).toBe('text');
  });

  it('reports which paths are existing files', async () => {
    writeFileSync(join(dir, 'f'), '');
    mkdirSync(join(dir, 'd'));
    expect(await service.filesExist(WS, [join(dir, 'f'), join(dir, 'd'), join(dir, 'x')])).toEqual([
      true,
      false,
      false,
    ]);
  });
});

describe('atomic save', () => {
  it('keeps the file mode and the encoding / line endings', async () => {
    const file = join(dir, 'script.sh');
    writeFileSync(file, Buffer.from([0xef, 0xbb, 0xbf, ...Buffer.from('a\r\nb\r\n')]));
    chmodSync(file, 0o755);
    const read = await service.read(WS, file, false);
    if (read.kind !== 'text') throw new Error('expected text');
    await service.write(WS, file, `${read.text}c\n`, read);
    expect(statSync(file).mode & 0o777).toBe(0o755);
    expect([...readFileSync(file)]).toEqual([0xef, 0xbb, 0xbf, ...Buffer.from('a\r\nb\r\nc\r\n')]);
  });

  it('writes through a symlink and leaves the link in place', async () => {
    mkdirSync(join(dir, 'real'));
    const target = join(dir, 'real', 'target.txt');
    writeFileSync(target, 'old');
    const link = join(dir, 'link.txt');
    symlinkSync(target, link);
    await service.write(WS, link, 'new', { encoding: 'utf8', bom: false, eol: 'lf' });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(target);
    expect(readFileSync(target, 'utf8')).toBe('new');
  });

  it('round-trips UTF-16 files', async () => {
    const file = join(dir, 'utf16.txt');
    const bytes = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('žluť\r\n', 'utf16le')]);
    writeFileSync(file, bytes);
    const read = await service.read(WS, file, false);
    if (read.kind !== 'text') throw new Error('expected text');
    expect(read).toMatchObject({ encoding: 'utf16le', bom: true, eol: 'crlf', text: 'žluť\n' });
    await service.write(WS, file, read.text, read);
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });

  it('refuses read-only files and new files in locked folders; saves writable ones in place', async () => {
    const utf8 = { encoding: 'utf8', bom: false, eol: 'lf' } as const;
    const locked = join(dir, 'locked');
    mkdirSync(locked);
    writeFileSync(join(locked, 'f.txt'), 'x');
    writeFileSync(join(locked, 'ro.txt'), 'x');
    chmodSync(join(locked, 'ro.txt'), 0o444);
    chmodSync(locked, 0o555);
    try {
      // The folder takes no temp file, but the file itself is writable: saved in place.
      await service.write(WS, join(locked, 'f.txt'), 'y', utf8);
      expect(readFileSync(join(locked, 'f.txt'), 'utf8')).toBe('y');
      await expect(service.write(WS, join(locked, 'ro.txt'), 'y', utf8)).rejects.toMatchObject({
        code: 'read-only',
      });
      await expect(service.write(WS, join(locked, 'new.txt'), 'y', utf8)).rejects.toMatchObject({
        code: 'permission-denied',
      });
    } finally {
      chmodSync(locked, 0o755);
    }
  });
});

describe('external changes', () => {
  /** What the renderer does on a change event: read the file and feed the state machine. */
  async function observe(state: SyncState, path: string): Promise<ReturnType<typeof observeDisk>> {
    const read = await service.read(WS, path, false);
    return observeDisk(
      state,
      read.kind === 'text'
        ? { kind: 'text', text: read.text }
        : read.kind === 'missing'
          ? { kind: 'deleted' }
          : { kind: 'unreadable' },
    );
  }

  /**
   * A fresh FSEvents stream is scheduled asynchronously (libuv's FSEvents thread): a change made
   * in the first moments after `watch()` can be missed. Repeats an idempotent `change` until the
   * watcher reports it; later changes on the same, now running stream are not repeated.
   */
  async function untilNoticed(path: string, change: () => unknown, what: string): Promise<void> {
    const deadline = Date.now() + 20_000;
    for (;;) {
      await change();
      try {
        await waitFor(() => changes.includes(path), { what, timeoutMs: 1000 });
        return;
      } catch (error) {
        if (Date.now() > deadline) throw error;
      }
    }
  }

  it('notifies writes, atomic replaces, deletes and re-creation of watched files', async () => {
    const file = join(dir, 'doc.md');
    writeFileSync(file, 'one');
    await service.watch([{ workspaceId: WS, path: file }]);
    expect(service.watchedDirectories()).toEqual([dir]);

    await untilNoticed(file, () => writeFileSync(file, 'two'), 'change event after write');
    const clean: SyncState = { base: 'one', buffer: 'one', disk: 'in-sync' };
    expect((await observe(clean, file)).reaction).toEqual({ kind: 'reload', text: 'two' });
    const dirty: SyncState = { base: 'one', buffer: 'mine', disk: 'in-sync' };
    expect((await observe(dirty, file)).disk).toBe('conflict');

    // Another editor saving atomically (temp file + rename) replaces the inode.
    changes.length = 0;
    writeFileSync(join(dir, '.doc.md.swp'), 'three');
    renameSync(join(dir, '.doc.md.swp'), file);
    await waitFor(() => changes.includes(file), {
      what: 'change event after atomic replace',
      timeoutMs: 20_000,
    });
    expect(readFileSync(file, 'utf8')).toBe('three');

    changes.length = 0;
    unlinkSync(file);
    await waitFor(() => changes.includes(file), {
      what: 'change event after delete',
      timeoutMs: 20_000,
    });
    expect((await observe(clean, file)).disk).toBe('deleted');

    changes.length = 0;
    writeFileSync(file, 'one');
    await waitFor(() => changes.includes(file), {
      what: 'change event after re-creation',
      timeoutMs: 20_000,
    });
    expect(await observe({ ...clean, disk: 'deleted' }, file)).toEqual({
      disk: 'in-sync',
      reaction: { kind: 'none' },
    });
  });

  it('own saves are recognised as in sync, and unwatching stops events', async () => {
    const file = join(dir, 'own.txt');
    writeFileSync(file, 'base');
    await service.watch([{ workspaceId: WS, path: file }]);
    await untilNoticed(
      file,
      () => service.write(WS, file, 'saved', { encoding: 'utf8', bom: false, eol: 'lf' }),
      'echo of the own save',
    );
    // After saving, base and buffer are both the saved text: the echo changes nothing.
    const saved: SyncState = { base: 'saved', buffer: 'saved', disk: 'in-sync' };
    expect((await observe(saved, file)).reaction).toEqual({ kind: 'none' });

    await service.watch([]);
    expect(service.watchedDirectories()).toEqual([]);
    changes.length = 0;
    writeFileSync(file, 'later');
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(changes).toEqual([]);
  });

  it('watches the target directory of a symlinked document', async () => {
    mkdirSync(join(dir, 'elsewhere'));
    const target = join(dir, 'elsewhere', 't.txt');
    writeFileSync(target, 'a');
    const link = join(dir, 'l.txt');
    symlinkSync(target, link);
    await service.watch([{ workspaceId: WS, path: link }]);
    expect(service.watchedDirectories().sort()).toEqual([dir, join(dir, 'elsewhere')].sort());
    await untilNoticed(
      link,
      () => writeFileSync(target, 'b'),
      'change reported under the link path',
    );
  });
});

describe('hot-exit backups', () => {
  const backup = {
    key: 'local:/x/a.ts',
    workspaceId: WS,
    path: '/x/a.ts',
    text: 'unsaved ✓',
    format: { encoding: 'utf8' as const, bom: false, eol: 'lf' as const },
    base: 'saved',
    savedAt: 1,
  };
  const backupsDir = (): string => join(dir, 'home', 'backups');
  const files = (): string[] => {
    try {
      return readdirSync(backupsDir()).sort();
    } catch {
      return [];
    }
  };

  it('stores, lists and deletes backups; unreadable files are skipped', async () => {
    service.saveBackup(backup);
    service.saveBackup({ ...backup, key: 'local:/x/b.ts', path: '/x/b.ts', savedAt: 2 });
    await service.backupsIdle();
    writeFileSync(join(backupsDir(), 'garbage.json'), '{not json');
    writeFileSync(join(backupsDir(), `${'f'.repeat(40)}.json`), '{not json');
    expect(service.listBackups().map((b) => b.path)).toEqual(['/x/a.ts', '/x/b.ts']);
    expect(service.listBackups()[0]).toEqual(backup);
    // Updating replaces the document's file.
    service.saveBackup({ ...backup, text: 'newer' });
    await service.backupsIdle();
    expect(service.listBackups().find((b) => b.key === backup.key)?.text).toBe('newer');
    expect(files().filter((name) => name.endsWith('.json'))).toHaveLength(4);
    service.deleteBackup(backup.key);
    service.deleteBackup('local:/never-saved');
    await service.backupsIdle();
    expect(service.listBackups().map((b) => b.path)).toEqual(['/x/b.ts']);
    expect(statSync(backupsDir()).mode & 0o777).toBe(0o700);
  });

  it('backups of older versions with a non-canonical path are kept, path and key normalised', () => {
    mkdirSync(backupsDir(), { recursive: true, mode: 0o700 });
    const legacy = { ...backup, key: 'local:/x/y/../a.ts/', path: '/x/y/../a.ts/' };
    writeFileSync(
      join(backupsDir(), `${'a'.repeat(40)}.json`),
      JSON.stringify({ version: 1, ...legacy }),
    );
    expect(service.listBackups()).toEqual([{ ...backup, key: 'local:/x/a.ts', path: '/x/a.ts' }]);
  });

  it('writes off the calling turn (review #27): saving returns before anything touches the disk', async () => {
    const big = { ...backup, text: 'x'.repeat(8 * 1024 * 1024) };
    service.saveBackup(big);
    // The old implementation wrote and fsynced synchronously right here.
    expect(files()).toEqual([]);
    await service.backupsIdle();
    expect(service.listBackups().map((b) => b.text.length)).toEqual([big.text.length]);
  });

  it('a write still in flight at quit never wins over a newer backup or a delete', async () => {
    service.saveBackup({ ...backup, text: 'old' });
    service.saveBackup({ ...backup, text: 'newest' });
    service.saveBackup({ ...backup, key: 'local:/x/gone.ts', path: '/x/gone.ts', text: 'gone' });
    service.deleteBackup('local:/x/gone.ts');
    // Quit: queued requests are done synchronously; the running ones land afterwards.
    service.dispose();
    await service.backupsIdle();
    const restarted = new DocumentService({
      hostFor: () => host,
      backupsDir: backupsDir(),
      logger,
      emitChanged: () => undefined,
    });
    try {
      expect(restarted.listBackups().map((b) => [b.path, b.text])).toEqual([['/x/a.ts', 'newest']]);
      // Superseded files and deletion markers are cleaned up at listing.
      expect(files()).toHaveLength(1);
      // A later session replaces and deletes the earlier session's file.
      restarted.saveBackup({ ...backup, text: 'next session' });
      await restarted.backupsIdle();
      expect(files()).toHaveLength(1);
      restarted.deleteBackup(backup.key);
      await restarted.backupsIdle();
      expect(files()).toEqual([]);
    } finally {
      restarted.dispose();
    }
  });

  it('a backup whose write is still in flight at quit is on disk when quit returns', async () => {
    service.saveBackup({ ...backup, text: 'only change' });
    // ⌘Q right away: the write has started but not finished.
    service.dispose();
    const sync = files().filter((name) => name.endsWith('.json'));
    expect(sync).toHaveLength(1);
    expect(readFileSync(join(backupsDir(), sync[0] as string), 'utf8')).toContain('only change');
    await service.backupsIdle();
    // A temp file of a run that died mid-write is removed at the next start.
    writeFileSync(join(backupsDir(), `.${'a'.repeat(40)}.json.999999.0badcafe.tmp`), 'partial');
    const restarted = new DocumentService({
      hostFor: () => host,
      backupsDir: backupsDir(),
      logger,
      emitChanged: () => undefined,
    });
    try {
      expect(restarted.listBackups().map((b) => b.text)).toEqual(['only change']);
      expect(files()).toHaveLength(1);
    } finally {
      restarted.dispose();
    }
  });

  it('reads backups of earlier versions (<hash>.json) and lets newer ones replace them', async () => {
    mkdirSync(backupsDir(), { recursive: true, mode: 0o700 });
    const hash = createHash('sha256').update(backup.key).digest('hex').slice(0, 40);
    writeFileSync(join(backupsDir(), `${hash}.json`), JSON.stringify({ version: 1, ...backup }));
    expect(service.listBackups()).toEqual([backup]);
    service.saveBackup({ ...backup, text: 'replaced' });
    await service.backupsIdle();
    expect(files()).toHaveLength(1);
    expect(service.listBackups()[0]?.text).toBe('replaced');
  });
});

describe('git HEAD contents', () => {
  const git = (cwd: string, ...args: string[]): void => {
    execFileSync('git', args, {
      cwd,
      env: {
        ...process.env,
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_AUTHOR_NAME: 't',
        GIT_AUTHOR_EMAIL: 't@t',
        GIT_COMMITTER_NAME: 't',
        GIT_COMMITTER_EMAIL: 't@t',
      },
      stdio: 'ignore',
    });
  };

  it('returns committed content and distinguishes absent, binary and non-repo files', async () => {
    const repo = join(dir, 'repo');
    mkdirSync(join(repo, 'src'), { recursive: true });
    git(repo, 'init', '-q');
    expect(await service.head(WS, join(repo, 'src', 'a.ts'))).toEqual({ kind: 'absent' });
    writeFileSync(join(repo, 'src', 'a.ts'), 'committed\r\n');
    writeFileSync(join(repo, 'img.bin'), Buffer.from([0, 1, 2]));
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    writeFileSync(join(repo, 'src', 'a.ts'), 'changed\n');
    expect(await service.head(WS, join(repo, 'src', 'a.ts'))).toMatchObject({
      kind: 'text',
      text: 'committed\n',
      eol: 'crlf',
    });
    expect(await service.head(WS, join(repo, 'img.bin'))).toEqual({ kind: 'binary' });
    writeFileSync(join(repo, 'src', 'new.ts'), 'x');
    expect(await service.head(WS, join(repo, 'src', 'new.ts'))).toEqual({ kind: 'absent' });
    // Deleted together with its folder: still found in HEAD.
    rmSync(join(repo, 'src'), { recursive: true });
    expect(await service.head(WS, join(repo, 'src', 'a.ts'))).toMatchObject({ kind: 'text' });
    mkdirSync(join(dir, 'plain'));
    expect(await service.head(WS, join(dir, 'plain', 'x.txt'))).toEqual({ kind: 'not-a-repo' });
  });
});

describe('search service (bundled ripgrep)', () => {
  const query: SearchQuery = {
    text: 'needle',
    caseSensitive: false,
    wholeWord: false,
    regex: false,
    include: '',
    exclude: '',
    useIgnoreFiles: true,
  };

  function createSearch(): {
    search: SearchService;
    run: (
      q: SearchQuery,
      root?: string,
    ) => Promise<{ files: SearchFileResult[]; summary: SearchSummary }>;
    changedRoots: string[];
    doneIds: string[];
  } {
    const results = new Map<string, SearchFileResult[]>();
    const done = new Map<string, (summary: SearchSummary) => void>();
    const changedRoots: string[] = [];
    const doneIds: string[] = [];
    const search = new SearchService({
      rgPath: bundledRgPath(),
      localHost: host,
      env: () => helperEnv(process.env),
      logger,
      watchers,
      sink: {
        results: (id, files) => results.set(id, [...(results.get(id) ?? []), ...files]),
        done: (id, summary) => {
          doneIds.push(id);
          done.get(id)?.(summary);
        },
        filesChanged: (root) => changedRoots.push(root),
      },
    });
    let counter = 0;
    const run = (q: SearchQuery, root = dir) =>
      new Promise<{ files: SearchFileResult[]; summary: SearchSummary }>((resolve) => {
        const id = `s${++counter}`;
        done.set(id, (summary) => {
          resolve({ files: results.get(id) ?? [], summary });
        });
        search.start(id, host, root, q);
      });
    return { search, run, changedRoots, doneIds };
  }

  beforeEach(() => {
    mkdirSync(join(dir, 'src'));
    mkdirSync(join(dir, 'dist'));
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, 'src', 'a.ts'), 'const needle = 1;\nNeedle();\n');
    writeFileSync(join(dir, 'src', 'b.md'), 'no match here\n');
    writeFileSync(join(dir, 'dist', 'out.js'), 'needle');
    writeFileSync(join(dir, '.hidden'), 'needle in a dotfile');
    writeFileSync(join(dir, '.git', 'config'), 'needle');
    writeFileSync(join(dir, 'ignored.log'), 'needle');
    writeFileSync(join(dir, '.gitignore'), '*.log\n');
  });

  it('finds matches with options, respecting ignore files and skipping .git', async () => {
    const { search, run } = createSearch();
    try {
      const all = await run(query);
      expect(all.files.map((f) => f.path).sort()).toEqual(
        [join(dir, '.hidden'), join(dir, 'dist', 'out.js'), join(dir, 'src', 'a.ts')].sort(),
      );
      expect(all.summary).toMatchObject({ files: 3, matches: 4, truncated: false });
      const a = all.files.find((f) => f.path.endsWith('a.ts'));
      expect(a?.lines).toEqual([
        { line: 1, column: 7, text: 'const needle = 1;', ranges: [[6, 12]] },
        { line: 2, column: 1, text: 'Needle();', ranges: [[0, 6]] },
      ]);

      const cased = await run({ ...query, caseSensitive: true, include: 'src' });
      expect(cased.summary.matches).toBe(1);
      const excluded = await run({ ...query, exclude: 'dist, .hidden' });
      expect(excluded.files.map((f) => f.path)).toEqual([join(dir, 'src', 'a.ts')]);
      const unignored = await run({ ...query, useIgnoreFiles: false });
      expect(unignored.files.map((f) => f.path)).toContain(join(dir, 'ignored.log'));
      const regex = await run({ ...query, text: 'need(le|xx)\\(', regex: true });
      expect(regex.summary.matches).toBe(1);
      const word = await run({ ...query, text: 'needl', wholeWord: true });
      expect(word.summary.matches).toBe(0);
      const invalid = await run({ ...query, text: '(', regex: true });
      expect(invalid.summary.problem?.kind).toBe('invalid-pattern');
    } finally {
      search.dispose();
    }
  });

  it('stops at the result cap and can be cancelled', async () => {
    const lines = Array.from({ length: 1000 }, () => 'needle').join('\n');
    for (let i = 0; i < 12; i++) writeFileSync(join(dir, `many${i}.txt`), lines);
    const { search, run, doneIds } = createSearch();
    try {
      const capped = await run(query);
      expect(capped.summary.truncated).toBe(true);
      expect(capped.summary.matches).toBeGreaterThanOrEqual(10_000);
      expect(capped.summary.matches).toBeLessThan(11_100);
      // A cancelled search never reports results or done.
      search.start('cancel-me', host, dir, query);
      search.cancel('cancel-me');
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(doneIds).not.toContain('cancel-me');
    } finally {
      search.dispose();
    }
  });

  it('never finds or lists the temp siblings of saves and Replaces; a leftover backup it does', async () => {
    writeFileSync(join(dir, 'src', '.a.ts.0a1b2c3d.vterm-tmp'), 'const needle = 2;');
    mkdirSync(join(dir, 'src', '.old.deadbeef.vterm-old'));
    writeFileSync(join(dir, 'src', '.old.deadbeef.vterm-old', 'x.ts'), 'needle');
    const { search, run } = createSearch();
    try {
      // Even an include glob that would match them cannot bring them back.
      const { files } = await run({ ...query, include: '*' });
      const temp = /\.vterm-tmp/;
      const backup = 'src/.old.deadbeef.vterm-old/x.ts';
      const paths = files.map((file) => file.path);
      expect(paths.filter((path) => temp.test(path))).toEqual([]);
      // The backup holds the user's original (M8): visible like any other file.
      expect(paths.some((path) => path.endsWith(backup))).toBe(true);
      const listed = await search.listFiles(host, dir);
      expect(listed.files.filter((file) => temp.test(file))).toEqual([]);
      expect(listed.files.some((file) => file.endsWith(backup))).toBe(true);
    } finally {
      search.dispose();
    }
  });

  it('lists files, caches the list and marks it stale after changes', async () => {
    const { search, changedRoots } = createSearch();
    try {
      const first = await search.listFiles(host, dir);
      expect(first.stale).toBe(false);
      expect([...first.files].sort()).toEqual(
        ['.gitignore', '.hidden', 'dist/out.js', 'src/a.ts', 'src/b.md'].sort(),
      );
      const cached = await search.listFiles(host, dir);
      expect(cached.files).toBe(first.files);
      writeFileSync(join(dir, 'src', 'c.ts'), '');
      // The recursive watcher marks the list stale; the next call serves it and refreshes.
      await waitFor(async () => (await search.listFiles(host, dir)).stale, {
        what: 'stale file list',
      });
      await waitFor(() => changedRoots.includes(dir), {
        what: 'filesChanged after refresh',
        timeoutMs: 20_000,
      });
      const fresh = await search.listFiles(host, dir);
      expect(fresh.files).toContain('src/c.ts');
      expect(fresh.stale).toBe(false);
    } finally {
      search.dispose();
    }
  });

  it('a file list evicted while it was being listed does not keep its root watched', async () => {
    const { search } = createSearch();
    const others = Array.from({ length: 16 }, (_, i) => {
      const other = join(dir, 'roots', `r${i}`);
      mkdirSync(other, { recursive: true });
      return other;
    });
    try {
      // The first root is the oldest when the 17th arrives: evicted while rg still runs.
      const first = search.listFiles(host, join(dir, 'src'));
      await Promise.all([first, ...others.map((other) => search.listFiles(host, other))]);
      expect(
        watchers.watchedRoots().filter((key) => key.endsWith(`\0${join(dir, 'src')}`)),
      ).toEqual([]);
    } finally {
      search.dispose();
    }
  });

  it('reports a host without rg as unavailable', async () => {
    const withoutRg: Host = {
      ...host,
      id: 'remote',
      kind: 'ssh',
      fs: host.fs,
      capabilities: host.capabilities,
      exec: () => Promise.reject(new HostError('not-found', 'rg: command not found')),
      spawnTerminal: () => Promise.reject(new HostError('unavailable', 'no terminals')),
      watch: () => {
        throw new HostError('unavailable', 'not watched');
      },
    };
    const { search, run } = createSearch();
    try {
      const outcome = await new Promise<SearchSummary>((resolve) => {
        const remote = new SearchService({
          rgPath: bundledRgPath(),
          localHost: host,
          env: () => ({}),
          logger,
          watchers,
          sink: {
            results: () => undefined,
            done: (_id, sum) => resolve(sum),
            filesChanged: () => undefined,
          },
        });
        remote.start('remote', withoutRg, dir, query);
      });
      expect(outcome.problem).toEqual({ kind: 'unavailable', message: 'rg: command not found' });
      await expect(search.listFiles(withoutRg, dir)).rejects.toMatchObject({ code: 'not-found' });
      // The local host is unaffected.
      expect((await run(query)).summary.matches).toBeGreaterThan(0);
    } finally {
      search.dispose();
    }
  });
});
