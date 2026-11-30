import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostError, type HostErrorCode, type TransferProgress } from '@shared/host/types';
import { LocalHost } from '../../../src/main/services/hosts/localHost';
import { isSameOrInside } from '../../../src/main/services/hosts/treeCopy';

let dir: string;
const trashed: string[] = [];

function makeHost(withTrash: boolean): LocalHost {
  return new LocalHost({
    launcher: { create: () => Promise.reject(new Error('unused')) },
    terminalConfig: () => ({ shell: '', shellIntegration: false }),
    integrationDir: '/integration',
    loginShell: '/bin/zsh',
    baseEnv: () => ({}),
    envOptions: {
      appVersion: '0',
      fallbackLocale: 'en_US.UTF-8',
      defaults: { HOME: '/', USER: 'u', SHELL: '/bin/zsh', PATH: '/usr/bin' },
    },
    ...(withTrash
      ? {
          trashItem: (path: string) => {
            trashed.push(path);
            rmSync(path, { recursive: true });
            return Promise.resolve(null);
          },
        }
      : {}),
  });
}
const host = makeHost(true);

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vt-ops-')));
  trashed.length = 0;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function hostError(promise: Promise<unknown>): Promise<HostErrorCode> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(HostError);
    return (error as HostError).code;
  }
  throw new Error('expected a HostError');
}

/** name → content | '->target' (symlink) | '/' (dir) for a whole tree, sorted. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (relative: string): void => {
    const path = join(root, relative);
    for (const name of readdirSync(path).sort()) {
      const child = relative ? `${relative}/${name}` : name;
      const info = lstatSync(join(root, child));
      if (info.isSymbolicLink()) out[child] = `->${readlinkSync(join(root, child))}`;
      else if (info.isDirectory()) {
        out[child] = '/';
        walk(child);
      } else out[child] = readFileSync(join(root, child), 'utf8');
    }
  };
  walk('');
  return out;
}

function makeTree(root: string): void {
  mkdirSync(join(root, 'a/b'), { recursive: true });
  writeFileSync(join(root, 'top.txt'), 'top');
  writeFileSync(join(root, 'a/b/deep.txt'), 'deep');
  writeFileSync(join(root, 'a/exec.sh'), '#!/bin/sh');
  chmodSync(join(root, 'a/exec.sh'), 0o750);
  symlinkSync('b/deep.txt', join(root, 'a/rel-link'));
  symlinkSync('/nowhere/at/all', join(root, 'broken'));
}

describe('LocalHost fs operations', () => {
  it('mkdir: single, recursive, existing', async () => {
    await host.fs.mkdir(join(dir, 'one'));
    expect(statSync(join(dir, 'one')).isDirectory()).toBe(true);
    expect(await hostError(host.fs.mkdir(join(dir, 'one')))).toBe('exists');
    expect(await hostError(host.fs.mkdir(join(dir, 'x/y')))).toBe('not-found');
    await host.fs.mkdir(join(dir, 'x/y/z'), { recursive: true });
    await host.fs.mkdir(join(dir, 'x/y/z'), { recursive: true });
    await host.fs.mkdir(join(dir, 'private'), { mode: 0o700 });
    expect(statSync(join(dir, 'private')).mode & 0o777).toBe(0o700);
  });

  it('rename refuses to overwrite unless asked, allows case-only renames', async () => {
    writeFileSync(join(dir, 'a'), 'A');
    writeFileSync(join(dir, 'b'), 'B');
    expect(await hostError(host.fs.rename(join(dir, 'a'), join(dir, 'b')))).toBe('exists');
    await host.fs.rename(join(dir, 'a'), join(dir, 'b'), { overwrite: true });
    expect(readFileSync(join(dir, 'b'), 'utf8')).toBe('A');
    expect(existsSync(join(dir, 'a'))).toBe(false);
    await host.fs.rename(join(dir, 'b'), join(dir, 'B'));
    expect(readdirSync(dir)).toEqual(['B']);
    expect(await hostError(host.fs.rename(join(dir, 'missing'), join(dir, 'c')))).toBe('not-found');
  });

  it('remove deletes files, links (not targets) and directories', async () => {
    makeTree(dir);
    await host.fs.remove(join(dir, 'a/rel-link'));
    expect(existsSync(join(dir, 'a/b/deep.txt'))).toBe(true);
    await host.fs.remove(join(dir, 'broken'));
    expect(await hostError(host.fs.remove(join(dir, 'a')))).toBe('not-empty');
    await host.fs.remove(join(dir, 'a'), { recursive: true });
    await host.fs.remove(join(dir, 'top.txt'));
    expect(readdirSync(dir)).toEqual([]);
    expect(await hostError(host.fs.remove(join(dir, 'gone')))).toBe('not-found');
  });

  it('trash uses the injected Trash and is unavailable without it', async () => {
    writeFileSync(join(dir, 'f'), '');
    await host.fs.trash(join(dir, 'f'));
    expect(trashed).toEqual([join(dir, 'f')]);
    expect(await hostError(host.fs.trash(join(dir, 'missing')))).toBe('not-found');
    expect(await hostError(makeHost(false).fs.trash(dir))).toBe('unavailable');
  });

  it('symlink stores the target verbatim', async () => {
    await host.fs.symlink('../relative target', join(dir, 'link'));
    expect(readlinkSync(join(dir, 'link'))).toBe('../relative target');
    expect(await hostError(host.fs.symlink('x', join(dir, 'link')))).toBe('exists');
    expect(await hostError(host.fs.symlink('', join(dir, 'empty')))).toBe('invalid-argument');
  });

  it('copy reproduces a tree with modes and links, reporting progress', async () => {
    makeTree(join(dir, 'src'));
    const updates: TransferProgress[] = [];
    await host.fs.copy(join(dir, 'src'), join(dir, 'dst'), {
      onProgress: (p) => updates.push(p),
    });
    expect(snapshot(join(dir, 'dst'))).toEqual(snapshot(join(dir, 'src')));
    expect(statSync(join(dir, 'dst/a/exec.sh')).mode & 0o777).toBe(0o750);
    const last = updates[updates.length - 1];
    expect(last).toMatchObject({ files: 3, totalFiles: 3, bytes: 16, totalBytes: 16 });
  });

  it('copy: exists, overwrite replaces, into itself is rejected, single file works', async () => {
    makeTree(join(dir, 'src'));
    mkdirSync(join(dir, 'dst'));
    writeFileSync(join(dir, 'dst/old'), 'old');
    expect(await hostError(host.fs.copy(join(dir, 'src'), join(dir, 'dst')))).toBe('exists');
    await host.fs.copy(join(dir, 'src'), join(dir, 'dst'), { overwrite: true });
    expect(existsSync(join(dir, 'dst/old'))).toBe(false);
    expect(await hostError(host.fs.copy(join(dir, 'src'), join(dir, 'src/inner')))).toBe(
      'invalid-argument',
    );
    await host.fs.copy(join(dir, 'src/top.txt'), join(dir, 'top copy.txt'));
    expect(readFileSync(join(dir, 'top copy.txt'), 'utf8')).toBe('top');
  });

  it('copy of a large file streams and can be aborted, leaving nothing behind', async () => {
    const big = Buffer.alloc(24 * 1024 * 1024, 7);
    writeFileSync(join(dir, 'big.bin'), big);
    const controller = new AbortController();
    const copy = host.fs.copy(join(dir, 'big.bin'), join(dir, 'copy.bin'), {
      signal: controller.signal,
      onProgress: (p) => {
        if (p.bytes > 0) controller.abort();
      },
    });
    expect(await hostError(copy)).toBe('aborted');
    expect(existsSync(join(dir, 'copy.bin'))).toBe(false);
    await host.fs.copy(join(dir, 'big.bin'), join(dir, 'copy.bin'));
    expect(readFileSync(join(dir, 'copy.bin')).equals(big)).toBe(true);
  });

  it('importLocal/exportLocal are local copies for the local host', async () => {
    makeTree(join(dir, 'src'));
    await host.fs.importLocal(join(dir, 'src'), join(dir, 'in'));
    await host.fs.exportLocal(join(dir, 'in'), join(dir, 'out'));
    expect(snapshot(join(dir, 'out'))).toEqual(snapshot(join(dir, 'src')));
  });

  it('readonly directories are copied with their mode', async () => {
    mkdirSync(join(dir, 'ro'));
    writeFileSync(join(dir, 'ro/f'), 'x');
    chmodSync(join(dir, 'ro'), 0o555);
    try {
      await host.fs.copy(join(dir, 'ro'), join(dir, 'ro-copy'));
      expect(statSync(join(dir, 'ro-copy')).mode & 0o777).toBe(0o555);
      expect(readFileSync(join(dir, 'ro-copy/f'), 'utf8')).toBe('x');
    } finally {
      chmodSync(join(dir, 'ro'), 0o755);
      if (existsSync(join(dir, 'ro-copy'))) chmodSync(join(dir, 'ro-copy'), 0o755);
    }
  });
});

describe('isSameOrInside', () => {
  it.each([
    ['/a', '/a', true],
    ['/a/b', '/a', true],
    ['/a/', '/a', true],
    ['/ab', '/a', false],
    ['/a', '/a/b', false],
    ['/a/../b', '/a', false],
    ['/x', '/', true],
  ])('%s inside %s = %s', (inner, outer, expected) => {
    expect(isSameOrInside(inner, outer)).toBe(expected);
  });
});
