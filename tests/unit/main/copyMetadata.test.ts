/**
 * Review round 2, M6: copies keep what Finder keeps — extended attributes (quarantine above all,
 * Finder tags), ACLs, BSD flags and dates — for small (cloned) and large (streamed) files, for
 * folders, for Finder imports and for moves to another volume.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';
import { tempDir, testHost } from './helpers/host';
import { mountVolume, type TestVolume, VOLUME_TIMEOUT_MS } from './helpers/volume';

const QUARANTINE = '0081;5f000000;Safari;';
const TAGS = 'bplist-tags';
const host = testHost();

function decorate(path: string): void {
  execFileSync('xattr', ['-w', 'com.apple.quarantine', QUARANTINE, path]);
  execFileSync('xattr', ['-w', 'com.apple.metadata:_kMDItemUserTags', TAGS, path]);
  execFileSync('chmod', ['+a', 'everyone deny writeextattr', path]);
  execFileSync('chflags', ['hidden', path]);
  utimesSync(path, 1_600_000_000, 1_600_000_000);
}

function expectDecorated(path: string): void {
  const xattr = (name: string): string =>
    execFileSync('xattr', ['-p', name, path], { encoding: 'utf8' }).trim();
  expect(xattr('com.apple.quarantine')).toBe(QUARANTINE);
  expect(xattr('com.apple.metadata:_kMDItemUserTags')).toBe(TAGS);
  const listing = execFileSync('ls', ['-ldOe', path], { encoding: 'utf8' });
  expect(listing).toContain('hidden');
  expect(listing).toContain('everyone deny writeextattr');
  expect(Math.round(statSync(path).mtimeMs / 1000)).toBe(1_600_000_000);
}

function undecorate(dir: string): void {
  execFileSync('chmod', ['-R', '-N', dir]);
  execFileSync('chflags', ['-R', 'nohidden', dir]);
}

let dir: string;
beforeEach(() => {
  dir = tempDir('vt-meta-');
});
afterEach(() => {
  undecorate(dir);
  rmSync(dir, { recursive: true, force: true });
});

/** A small file (cloned), a large one (streamed) and a folder holding both. */
function fixture(root: string): void {
  mkdirSync(join(root, 'folder'), { recursive: true });
  writeFileSync(join(root, 'folder', 'small.bin'), Buffer.alloc(1024, 1));
  writeFileSync(join(root, 'folder', 'big.bin'), Buffer.alloc(9 * 1024 * 1024, 2));
  decorate(join(root, 'folder', 'small.bin'));
  decorate(join(root, 'folder', 'big.bin'));
  decorate(join(root, 'folder'));
}

describe('copies keep metadata like Finder', () => {
  it('copy within a volume: files (cloned and streamed) and the folder', async () => {
    fixture(dir);
    await host.fs.copy(join(dir, 'folder'), join(dir, 'copy'));
    for (const path of ['copy', 'copy/small.bin', 'copy/big.bin']) expectDecorated(join(dir, path));
  });

  it('a locked original gives a copy that can still be put in place (flags like a save)', async () => {
    writeFileSync(join(dir, 'locked.txt'), 'L');
    execFileSync('chflags', ['uchg,hidden', join(dir, 'locked.txt')]);
    try {
      writeFileSync(join(dir, 'there.txt'), 'old');
      // Replace swaps the finished copy over the existing file: a locked copy could not move.
      await host.fs.copy(join(dir, 'locked.txt'), join(dir, 'there.txt'), { overwrite: true });
      const listing = execFileSync('ls', ['-lO', join(dir, 'there.txt')], { encoding: 'utf8' });
      expect(listing).toContain('hidden');
      expect(listing).not.toContain('uchg');
    } finally {
      execFileSync('chflags', ['nouchg', join(dir, 'locked.txt')]);
    }
  });

  it('a Finder import keeps the quarantine of a downloaded file', async () => {
    const outside = join(dir, 'Downloads');
    mkdirSync(outside);
    writeFileSync(join(outside, 'installer.pkg'), 'pkg');
    decorate(join(outside, 'installer.pkg'));
    mkdirSync(join(dir, 'project'));
    await host.fs.importLocal(
      join(outside, 'installer.pkg'),
      join(dir, 'project', 'installer.pkg'),
    );
    expectDecorated(join(dir, 'project', 'installer.pkg'));
  });

  describe('to another volume', () => {
    let volume: TestVolume;
    beforeAll(() => {
      volume = mountVolume({ caseSensitive: false, sizeMb: 48 });
    }, VOLUME_TIMEOUT_MS);
    afterAll(() => {
      undecorate(volume.root);
      volume.detach();
    }, VOLUME_TIMEOUT_MS);

    it('a move copies, keeps everything, and only then removes the source', async () => {
      fixture(dir);
      await host.fs.rename(join(dir, 'folder'), join(volume.root, 'moved'));
      for (const path of ['moved', 'moved/small.bin', 'moved/big.bin'])
        expectDecorated(join(volume.root, path));
      expect(() => statSync(join(dir, 'folder'))).toThrow();
    });
  });
});
