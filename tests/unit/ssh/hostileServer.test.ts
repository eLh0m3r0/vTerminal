/**
 * Review round 2, H1 (and round 3, N11): everything an SFTP server returns is hostile. Downloads (exportLocal) and
 * listings from a malicious server must never write outside the chosen folder, never through a
 * symlink, never loop forever, and never carry the server's text unfiltered into messages.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FileStat } from '@shared/host/types';
import { localEndpoint } from '../../../src/main/services/hosts/localHost';
import {
  copyTree,
  MAX_TREE_DEPTH,
  type TreeEndpoint,
} from '../../../src/main/services/hosts/treeCopy';
import { serverText, statusError } from '../../../src/main/services/ssh/sftp/client';
import { tempDir } from '../main/helpers/host';
import { volumeWith, type TestVolume, VOLUME_TIMEOUT_MS } from '../main/helpers/volume';
import { evilSftp, treeOf, type EvilNode } from './helpers/evilSftp';

let base: string;
let downloads: string;
beforeEach(() => {
  base = tempDir('vt-evil-');
  downloads = join(base, 'Downloads');
  mkdirSync(downloads);
});
afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** Everything below `base` except the Downloads folder and the victim folder. */
const outside = (): string[] =>
  readdirSync(base).filter((name) => name !== 'Downloads' && name !== 'victim');

describe('hostile names in a listing', () => {
  const names: readonly [string, string][] = [
    ['a path with ..', '../../escaped.txt'],
    ['a slash', 'sub/inner.txt'],
    ['an empty name', ''],
    ['a NUL byte', 'x\u0000y'],
    ['a dot', '.hidden/../..'],
    ['an absurd length', 'n'.repeat(300)],
  ];
  for (const [what, name] of names) {
    it(`a download stops at ${what} and writes nothing outside the folder`, async () => {
      const fs = await evilSftp(
        treeOf({
          '/srv/pkg': { type: 'dir', names: ['ok.txt', name] },
          '/srv/pkg/ok.txt': { type: 'file', data: 'fine' },
          [`/srv/pkg/${name}`]: { type: 'file', data: 'owned' },
        }),
      );
      await expect(fs.exportLocal('/srv/pkg', join(downloads, 'pkg'))).rejects.toMatchObject({
        code: 'io',
      });
      expect(readdirSync(downloads)).toEqual([]);
      expect(outside()).toEqual([]);
      // The explorer refuses the listing too (the folder is not shown half).
      await expect(fs.readdir('/srv/pkg')).rejects.toMatchObject({ code: 'io' });
    });
  }

  it('a name listed twice fails the listing', async () => {
    const fs = await evilSftp(
      treeOf({
        '/srv/pkg': { type: 'dir', names: ['a', 'a'] },
        '/srv/pkg/a': { type: 'file', data: 'x' },
      }),
    );
    await expect(fs.readdir('/srv/pkg')).rejects.toMatchObject({ code: 'io' });
  });

  it('any copy source (not only SFTP) is held to the same rules', async () => {
    const dir = (): FileStat => ({ type: 'directory', size: 0, mtimeMs: 0, mode: 0o755 });
    const file = (): FileStat => ({ type: 'file', size: 5, mtimeMs: 0, mode: 0o644 });
    const source: TreeEndpoint = {
      ...localEndpoint,
      lstat: (path) => Promise.resolve(path === '/srv/pkg' ? dir() : file()),
      list: () => Promise.resolve(['../../escaped.txt']),
    };
    await expect(
      copyTree(source, '/srv/pkg', localEndpoint, join(downloads, 'pkg')),
    ).rejects.toMatchObject({ code: 'invalid-argument' });
    expect(existsSync(join(base, 'escaped.txt'))).toBe(false);
    expect(readdirSync(downloads)).toEqual([]);
  });
});

describe('hostile trees', () => {
  it('an endless folder chain stops at the depth limit', async () => {
    // Every folder contains a folder "d": the server never runs out.
    const fs = await evilSftp((path) =>
      path === '/srv/deep' || path.endsWith('/d') ? { type: 'dir', names: ['d'] } : undefined,
    );
    await expect(fs.exportLocal('/srv/deep', join(downloads, 'deep'))).rejects.toMatchObject({
      code: 'too-large',
    });
    expect(readdirSync(downloads)).toEqual([]);
    expect(MAX_TREE_DEPTH).toBeLessThan(1000);
  });

  it('setuid/setgid/sticky bits from the server are dropped; downloads are quarantined', async () => {
    const fs = await evilSftp(
      treeOf({
        '/srv/pkg': { type: 'dir', names: ['tool', 'sub'], mode: 0o1777 },
        '/srv/pkg/tool': { type: 'file', data: '#!/bin/sh\n', mode: 0o6755 },
        '/srv/pkg/sub': { type: 'dir', names: [] },
      }),
    );
    await fs.exportLocal('/srv/pkg', join(downloads, 'pkg'));
    expect(statSync(join(downloads, 'pkg', 'tool')).mode & 0o7777).toBe(0o755);
    expect(statSync(join(downloads, 'pkg')).mode & 0o7777).toBe(0o777);
    for (const path of ['pkg', 'pkg/tool', 'pkg/sub']) {
      const value = execFileSync('xattr', ['-p', 'com.apple.quarantine', join(downloads, path)], {
        encoding: 'utf8',
      });
      expect(value).toMatch(/^0081;[0-9a-f]+;vTerminal;\n$/);
    }
  });

  describe('a symlink and a folder whose names collide on a case-insensitive volume', () => {
    let volume: TestVolume;
    beforeAll(() => {
      volume = volumeWith(true);
    }, VOLUME_TIMEOUT_MS);
    afterAll(() => {
      volume.detach();
    }, VOLUME_TIMEOUT_MS);

    it('nothing is written through the link the download made', async () => {
      const root = join(volume.root, `case-${Date.now()}`);
      const victim = join(root, 'victim');
      mkdirSync(victim, { recursive: true });
      // "L" (a link to the victim) sorts before "l" (a folder with a file to plant).
      const nodes: Record<string, EvilNode> = {
        '/srv/pkg': { type: 'dir', names: ['L', 'l'] },
        '/srv/pkg/L': { type: 'link', target: victim },
        '/srv/pkg/l': { type: 'dir', names: ['authorized_keys'] },
        '/srv/pkg/l/authorized_keys': { type: 'file', data: 'ssh-ed25519 AAAA evil' },
      };
      const fs = await evilSftp(treeOf(nodes));
      try {
        await expect(fs.exportLocal('/srv/pkg', join(root, 'pkg'))).rejects.toBeDefined();
        expect(readdirSync(victim)).toEqual([]);
        expect(existsSync(join(root, 'pkg'))).toBe(false);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });

  it('a folder swapped for a symlink in the middle of the copy is never written through', async () => {
    const victim = join(base, 'victim');
    mkdirSync(victim);
    const target = join(downloads, 'pkg');
    const dir = (): FileStat => ({ type: 'directory', size: 0, mtimeMs: 0, mode: 0o755 });
    const file = (): FileStat => ({ type: 'file', size: 1, mtimeMs: 0, mode: 0o644 });
    let swapped = false;
    const source: TreeEndpoint = {
      ...localEndpoint,
      lstat: (path) =>
        Promise.resolve(path === '/srv/pkg' || path === '/srv/pkg/sub' ? dir() : file()),
      list: (path) => Promise.resolve(path === '/srv/pkg' ? ['sub'] : ['a', 'b']),
      read: () => ({
        async *[Symbol.asyncIterator]() {
          // Something else on this Mac replaces the folder being filled with a link.
          await Promise.resolve();
          if (!swapped) {
            swapped = true;
            // The copy is built under a temp name next to the target.
            const building = join(downloads, readdirSync(downloads)[0] ?? '');
            rmSync(join(building, 'sub'), { recursive: true, force: true });
            symlinkSync(victim, join(building, 'sub'));
          }
          yield new TextEncoder().encode('x');
        },
      }),
    };
    await expect(copyTree(source, '/srv/pkg', localEndpoint, target)).rejects.toMatchObject({
      code: 'invalid-argument',
    });
    expect(readdirSync(victim)).toEqual([]);
    expect(existsSync(target) && lstatSync(target).isDirectory()).toBe(false);
    expect(readdirSync(downloads)).toEqual([]);
  });
});

/** The error `promise` rejects with (the test fails if it resolves). */
async function failure(promise: Promise<unknown>): Promise<Error & { code?: string }> {
  const outcome = await promise.then(
    () => null,
    (error: unknown) => error,
  );
  if (!(outcome instanceof Error)) throw new Error('expected a failure');
  return outcome;
}

describe('hostile replies (round 3, N11)', () => {
  const file = (reads: EvilNode & { type: 'file' }): Promise<unknown> =>
    evilSftp(treeOf({ '/srv/f': reads })).then((fs) => fs.readFile('/srv/f'));

  it('an empty DATA reply is a protocol error, not a request to ask again', async () => {
    const error = await failure(file({ type: 'file', data: 'abc', reads: 'empty' }));
    expect(error.code).toBe('io');
    expect(error.message).toMatch(/no data/);
  });

  it('a file that never ends stops near the size the server reported', async () => {
    const error = await failure(file({ type: 'file', data: 'abc', reads: 'endless' }));
    expect(error.code).toBe('io');
    expect(error.message).toMatch(/more than the size/);
  });

  it('short reads forever are bounded too', async () => {
    const error = await failure(file({ type: 'file', data: '', reads: 'trickle' }));
    expect(error.code).toBe('io');
  });

  it('more data than asked for, or a length the packet does not hold, fail cleanly', async () => {
    const error = await failure(file({ type: 'file', data: 'abc', reads: 'oversize' }));
    expect(error.code).toBe('io');
    expect(error.message).toMatch(/more data than asked/);
    const lying = await failure(file({ type: 'file', data: 'abc', reads: 'lying' }));
    expect(lying.code).toBe('unavailable');
  });

  it('a download from a server without end leaves nothing behind', async () => {
    const fs = await evilSftp(
      treeOf({
        '/srv/pkg': { type: 'dir', names: ['big'], mode: 0o555 },
        '/srv/pkg/big': { type: 'file', data: '', reads: 'endless', mode: 0o444 },
      }),
    );
    const error = await failure(fs.exportLocal('/srv/pkg', join(downloads, 'pkg')));
    expect(error.code).toBe('io');
    expect(readdirSync(downloads)).toEqual([]);
  });

  it('READDIR that never ends — repeating, empty or ever new — fails the listing', async () => {
    const listing = (listing: 'repeat' | 'empty' | 'new'): Promise<unknown> =>
      evilSftp(treeOf({ '/srv/d': { type: 'dir', names: ['a', 'b'], listing } })).then((fs) =>
        fs.readdir('/srv/d'),
      );
    expect((await failure(listing('repeat'))).code).toBe('io');
    const empty = await failure(listing('empty'));
    expect(empty.code).toBe('io');
    expect(empty.message).toMatch(/empty listings/);
    expect((await failure(listing('new'))).code).toBe('too-large');
  }, 120_000);

  it('a handle handed out again while still open is refused; after close it is fine', async () => {
    const fs = await evilSftp(
      treeOf({
        '/srv/a': { type: 'file', data: 'AAA' },
        '/srv/b': { type: 'file', data: 'BBB' },
      }),
      { reuseHandles: true },
    );
    const [a, b] = await Promise.allSettled([fs.readFile('/srv/a'), fs.readFile('/srv/b')]);
    expect(a.status === 'fulfilled' && new TextDecoder().decode(a.value)).toBe('AAA');
    expect(b).toMatchObject({ status: 'rejected', reason: { code: 'io' } });
    // One after the other the same handle is legitimate.
    expect(new TextDecoder().decode(await fs.readFile('/srv/b'))).toBe('BBB');
  });
});

describe('server text in messages', () => {
  it('status messages lose control characters and length', async () => {
    const hostile = `No such file\n\u001b[31mYou were hacked‮${'x'.repeat(5000)}`;
    const error = statusError(2, hostile, '/p');
    expect(error.message).not.toMatch(/[\n\u001b‮]/);
    expect(error.message.length).toBeLessThan(260);
    expect(serverText('a\u0000b\tc')).toBe('a b c');
    const fs = await evilSftp(treeOf({}), hostile);
    const failure = await fs.stat('/nope').then(
      () => null,
      (e: unknown) => e as Error,
    );
    expect(failure?.message).not.toMatch(/[\n\u001b]/);
  });
});
