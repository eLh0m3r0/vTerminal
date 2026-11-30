/**
 * Saving like a careful editor (review 1, #16): `writeFile` with `atomic` replaces a file through
 * a temp file only when that keeps everything the file is — otherwise it writes in place — and
 * refuses read-only files instead of silently replacing them.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import {
  chmodSync,
  chownSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadNative } from '../../../src/daemon/native';
import { LocalHost } from '../../../src/main/services/hosts/localHost';
import { saveFile, type FileMetadata } from '../../../src/main/services/hosts/localSave';
import { hostOptions, tempDir, testHost } from './helpers/host';
import { mountVolume, type TestVolume, VOLUME_TIMEOUT_MS } from './helpers/volume';

const host = testHost();
const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const save = (path: string, text: string | Uint8Array): Promise<void> =>
  host.fs.writeFile(path, typeof text === 'string' ? encode(text) : text, { atomic: true });
const litter = (dir: string): string[] => readdirSync(dir).filter((name) => name.includes('vterm'));

let dir: string;
beforeEach(() => {
  dir = tempDir('vt-save-');
});
afterEach(() => {
  chmodSync(dir, 0o755);
  // Tests clear the flags they set; this keeps a failed one from leaving an undeletable file.
  execFileSync('chflags', ['-R', 'nouchg,nouappnd', dir]);
  rmSync(dir, { recursive: true, force: true });
});

// BSD file flags as `ls -lO` and fileFlags report them (<sys/stat.h>).
const UF_NODUMP = 0x1;
const UF_OPAQUE = 0x8;
const UF_COMPRESSED = 0x20;
const UF_TRACKED = 0x40;
const UF_DATAVAULT = 0x80;
const UF_HIDDEN = 0x8000;
const SF_ARCHIVED = 0x10000;
const SF_IMMUTABLE = 0x20000;
const SF_APPEND = 0x40000;
const SF_RESTRICTED = 0x80000;
const native = loadNative(resolve('native/vtnative/build/Release/vtnative.node'));
const flagsOf = (path: string): number => native.fileFlags(path);
const chflags = (flags: string, path: string): void => {
  execFileSync('chflags', [flags, path]);
};

describe('atomic save and BSD file flags', () => {
  it('a replaced file stays hidden (chflags hidden)', async () => {
    const file = join(dir, 'secret.txt');
    writeFileSync(file, 'old');
    chflags('hidden', file);
    const inode = statSync(file).ino;
    await save(file, 'new');
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(statSync(file).ino).not.toBe(inode); // replaced atomically, not overwritten
    expect(flagsOf(file)).toBe(UF_HIDDEN);
    expect(litter(dir)).toEqual([]);
  });

  it('a replaced file keeps nodump and opaque', async () => {
    const file = join(dir, 'scratch.txt');
    writeFileSync(file, 'old');
    chflags('nodump,opaque', file);
    const inode = statSync(file).ino;
    await save(file, 'new');
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(statSync(file).ino).not.toBe(inode);
    expect(flagsOf(file)).toBe(UF_NODUMP | UF_OPAQUE);
  });

  it('a compressed file is saved uncompressed: UF_COMPRESSED is never carried over', async () => {
    const plain = join(dir, 'plain.txt');
    const file = join(dir, 'packed.txt');
    writeFileSync(plain, 'compress me\n'.repeat(4000));
    execFileSync('ditto', ['--hfsCompression', plain, file]);
    chflags('hidden', file);
    expect(flagsOf(file)).toBe(UF_COMPRESSED | UF_HIDDEN);
    const inode = statSync(file).ino;
    await save(file, 'new content');
    expect(readFileSync(file, 'utf8')).toBe('new content');
    expect(statSync(file).ino).not.toBe(inode);
    expect(flagsOf(file)).toBe(UF_HIDDEN);
  });

  it('refuses a file flagged immutable or append-only, whatever its mode says', async () => {
    for (const flag of ['uchg', 'uappnd']) {
      const file = join(dir, `${flag}.txt`);
      writeFileSync(file, 'original');
      chmodSync(file, 0o644);
      chflags(flag, file);
      const before = flagsOf(file);
      try {
        await expect(save(file, 'changed')).rejects.toMatchObject({ code: 'read-only' });
        expect(readFileSync(file, 'utf8')).toBe('original');
        expect(flagsOf(file)).toBe(before);
        expect(litter(dir)).toEqual([]);
      } finally {
        chflags(`no${flag}`, file);
      }
    }
  });

  it('system flags only root can set: schg/sappnd are refused, SF_* and kernel bits never set', async () => {
    const file = join(dir, 'system.txt');
    writeFileSync(file, 'original');
    let reported = 0;
    const set: number[] = [];
    const metadata: FileMetadata = {
      copyXattrs: (from, to) => native.copyXattrs(from, to),
      fileFlags: (path) => (path === file ? reported : native.fileFlags(path)),
      setFileFlags: (fd, flags) => {
        set.push(flags);
        native.setFileFlags(fd, flags);
      },
    };
    for (const locked of [SF_IMMUTABLE, SF_APPEND]) {
      reported = locked | UF_HIDDEN;
      await expect(saveFile(file, encode('changed'), 0o644, metadata)).rejects.toMatchObject({
        code: 'read-only',
      });
      expect(readFileSync(file, 'utf8')).toBe('original');
    }
    expect(set).toEqual([]);
    reported =
      UF_HIDDEN | UF_COMPRESSED | UF_TRACKED | UF_DATAVAULT | SF_ARCHIVED | SF_RESTRICTED | 0x10;
    await saveFile(file, encode('changed'), 0o644, metadata);
    expect(readFileSync(file, 'utf8')).toBe('changed');
    expect(set).toEqual([UF_HIDDEN]);
    expect(native.fileFlags(file)).toBe(UF_HIDDEN);
  });

  it('saves in place in a folder that is immutable or append-only (it refuses the swap)', async () => {
    for (const flag of ['uchg', 'uappnd']) {
      const folder = join(dir, flag);
      mkdirSync(folder);
      const file = join(folder, 'f.txt');
      writeFileSync(file, 'a much longer old content');
      chflags('hidden', file);
      const inode = statSync(file).ino;
      chflags(flag, folder);
      try {
        await save(file, 'short');
        expect(readFileSync(file, 'utf8')).toBe('short');
        expect(statSync(file).ino).toBe(inode);
        expect(flagsOf(file)).toBe(UF_HIDDEN);
        expect(litter(folder)).toEqual([]);
      } finally {
        chflags(`no${flag}`, folder);
      }
    }
  });

  it('creates a new file directly in an append-only folder, leaving nothing behind', async () => {
    const folder = join(dir, 'log');
    mkdirSync(folder);
    chflags('uappnd', folder);
    try {
      await save(join(folder, 'new.txt'), 'created');
      expect(readFileSync(join(folder, 'new.txt'), 'utf8')).toBe('created');
      expect(litter(folder)).toEqual([]);
    } finally {
      chflags('nouappnd', folder);
    }
  });

  it('without vtnative an existing file is written in place and keeps its flags', async () => {
    const file = join(dir, 'plain.txt');
    writeFileSync(file, 'old content');
    chflags('hidden', file);
    const inode = statSync(file).ino;
    await saveFile(file, encode('new'), 0o644, null);
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(statSync(file).ino).toBe(inode);
    expect(flagsOf(file)).toBe(UF_HIDDEN);
  });
});

describe('atomic save', () => {
  it('refuses a read-only file instead of replacing it', async () => {
    const file = join(dir, 'locked.txt');
    writeFileSync(file, 'original');
    chmodSync(file, 0o444);
    await expect(save(file, 'changed')).rejects.toMatchObject({ code: 'read-only' });
    expect(readFileSync(file, 'utf8')).toBe('original');
    expect(statSync(file).mode & 0o777).toBe(0o444);
    expect(litter(dir)).toEqual([]);
  });

  it('keeps hard links: every name sees the new content', async () => {
    const file = join(dir, 'a.txt');
    writeFileSync(file, 'old');
    linkSync(file, join(dir, 'b.txt'));
    const inode = statSync(file).ino;
    await save(file, 'new');
    expect(readFileSync(join(dir, 'b.txt'), 'utf8')).toBe('new');
    expect(statSync(file)).toMatchObject({ ino: inode, nlink: 2 });
  });

  it('writes through a dangling symlink (chain) by creating its target', async () => {
    symlinkSync('second', join(dir, 'first'));
    symlinkSync('sub/missing.txt', join(dir, 'second'));
    mkdirSync(join(dir, 'sub'));
    await save(join(dir, 'first'), 'created');
    expect(lstatSync(join(dir, 'first')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(dir, 'first'))).toBe('second');
    expect(readlinkSync(join(dir, 'second'))).toBe('sub/missing.txt');
    expect(readFileSync(join(dir, 'sub', 'missing.txt'), 'utf8')).toBe('created');
  });

  it('keeps the extended attributes, the group and the mode of a replaced file', async () => {
    const file = join(dir, 'meta.txt');
    writeFileSync(file, 'old');
    chmodSync(file, 0o640);
    execFileSync('xattr', ['-w', 'com.vterminal.test', 'kept', file]);
    const groups = process.getgroups?.() ?? [];
    const group = groups.find((gid) => gid !== statSync(file).gid);
    if (group !== undefined) chownSync(file, statSync(file).uid, group);
    const before = statSync(file);
    await save(file, 'new');
    const after = statSync(file);
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(after.ino).not.toBe(before.ino); // replaced atomically, not overwritten
    expect(after.mode & 0o7777).toBe(0o640);
    expect(after.gid).toBe(before.gid);
    expect(execFileSync('xattr', ['-p', 'com.vterminal.test', file], { encoding: 'utf8' })).toBe(
      'kept\n',
    );
    expect(litter(dir)).toEqual([]);
  });

  it('a file with an access control list keeps it: it is saved in place', async () => {
    for (const rule of ['everyone deny writeattr', 'everyone deny delete']) {
      const file = join(dir, 'guarded.txt');
      writeFileSync(file, 'old');
      execFileSync('chmod', ['+a', rule, file]);
      const inode = statSync(file).ino;
      try {
        await save(file, 'new');
        expect(readFileSync(file, 'utf8')).toBe('new');
        expect(statSync(file).ino).toBe(inode);
        expect(execFileSync('ls', ['-le', file], { encoding: 'utf8' })).toContain(rule);
        expect(litter(dir)).toEqual([]);
      } finally {
        execFileSync('chmod', ['-N', file]);
        rmSync(file);
      }
    }
  });

  it('saves a writable file in a folder it cannot create files in (in place)', async () => {
    const folder = join(dir, 'locked');
    mkdirSync(folder);
    const file = join(folder, 'f.txt');
    writeFileSync(file, 'a much longer old content');
    const inode = statSync(file).ino;
    chmodSync(folder, 0o555);
    try {
      await save(file, 'short');
      expect(readFileSync(file, 'utf8')).toBe('short');
      expect(statSync(file).ino).toBe(inode);
      expect(litter(folder)).toEqual([]);
    } finally {
      chmodSync(folder, 0o755);
    }
  });

  it('saves files whose names are at the length limit', async () => {
    const file = join(dir, `${'a'.repeat(251)}.txt`); // 255 characters
    writeFileSync(file, 'old');
    await save(file, 'new');
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(litter(dir)).toEqual([]);
  });

  describe('on a full volume', () => {
    let volume: TestVolume;
    beforeAll(() => {
      volume = mountVolume({ caseSensitive: false, sizeMb: 24 });
    }, VOLUME_TIMEOUT_MS);
    afterAll(() => {
      volume.detach();
    }, VOLUME_TIMEOUT_MS);

    it('a save that does not fit fails and leaves the file as it was', async () => {
      const file = join(volume.root, 'doc.txt');
      writeFileSync(file, 'original');
      await expect(save(file, randomBytes(40 * 1024 * 1024))).rejects.toMatchObject({
        code: 'io',
      });
      expect(readFileSync(file, 'utf8')).toBe('original');
      expect(litter(volume.root)).toEqual([]);
      expect(existsSync(file)).toBe(true);
    });

    it('an in-place save that does not fit is refused before the file is touched', async () => {
      // Hard links force the in-place path; the disk has less room than the new content.
      const file = join(volume.root, 'linked.txt');
      writeFileSync(file, 'original');
      linkSync(file, join(volume.root, 'other-name.txt'));
      const filler = join(volume.root, 'filler.bin');
      writeFileSync(filler, Buffer.alloc(14 * 1024 * 1024, 1));
      try {
        await expect(save(file, randomBytes(12 * 1024 * 1024))).rejects.toMatchObject({
          code: 'io',
        });
        expect(readFileSync(file, 'utf8')).toBe('original');
      } finally {
        rmSync(filler, { force: true });
      }
    });
  });
});

describe('volumes without extended attributes', () => {
  it('a failing attribute copy falls back to writing in place instead of failing the save', async () => {
    const native = loadNative(resolve('native/vtnative/build/Release/vtnative.node'));
    const failing = new LocalHost({
      ...hostOptions(),
      fileMetadata: () => ({
        fileFlags: (path) => native.fileFlags(path),
        setFileFlags: (fd, flags) => {
          native.setFileFlags(fd, flags);
        },
        copyXattrs: () =>
          Promise.reject(Object.assign(new Error('Operation not supported'), { code: 'ENOTSUP' })),
      }),
    });
    const file = join(dir, 'share.txt');
    writeFileSync(file, 'old');
    const inode = statSync(file).ino;
    await failing.fs.writeFile(file, encode('new'), { atomic: true });
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(statSync(file).ino).toBe(inode);
    expect(litter(dir)).toEqual([]);
  });
});
