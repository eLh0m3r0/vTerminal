/**
 * vtnative.trashItem against the real NSFileManager — on a throwaway APFS disk image, so the item
 * lands in that volume's own Trash (`.Trashes/<uid>`) and never in the user's ~/.Trash.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadNative } from '../../src/daemon/native';
import { NATIVE_PATH } from './helpers/daemon';
import { detachImage } from '../unit/main/helpers/volume';

const native = loadNative(NATIVE_PATH);
let dir: string;
let mount: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vt-trash-')));
  mount = join(dir, 'mnt');
  execFileSync('/usr/bin/hdiutil', [
    'create',
    '-size',
    '16m',
    '-fs',
    'APFS',
    '-volname',
    'vttrash',
    '-quiet',
    join(dir, 'img.dmg'),
  ]);
  execFileSync('/usr/bin/hdiutil', [
    'attach',
    join(dir, 'img.dmg'),
    '-nobrowse',
    '-mountpoint',
    mount,
    '-quiet',
  ]);
});

afterAll(() => {
  try {
    detachImage(mount);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('vtnative.trashItem', () => {
  it('moves a file to the Trash of its volume and says where it went', async () => {
    const file = join(mount, 'notes.txt');
    writeFileSync(file, 'keep me');
    const resulting = await native.trashItem(file);
    expect(existsSync(file)).toBe(false);
    expect(resulting).toBe(join(mount, '.Trashes', String(userInfo().uid), 'notes.txt'));
    expect(readFileSync(resulting ?? '', 'utf8')).toBe('keep me');
  });

  it('resolves name collisions in the Trash and moves folders whole', async () => {
    const first = join(mount, 'notes.txt');
    writeFileSync(first, 'second copy');
    const resulting = await native.trashItem(first);
    expect(resulting).not.toBe(join(mount, '.Trashes', String(userInfo().uid), 'notes.txt'));
    expect(readFileSync(resulting ?? '', 'utf8')).toBe('second copy');

    const folder = join(mount, 'folder');
    mkdirSync(join(folder, 'inner'), { recursive: true });
    writeFileSync(join(folder, 'inner', 'a.txt'), 'a');
    const moved = await native.trashItem(folder);
    expect(basename(moved ?? '')).toBe('folder');
    expect(readFileSync(join(moved ?? '', 'inner', 'a.txt'), 'utf8')).toBe('a');
  });

  it('rejects a missing path with ENOENT and a relative path synchronously', async () => {
    await expect(native.trashItem(join(mount, 'missing'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    expect(() => native.trashItem('relative/path')).toThrow(/absolute/);
  });
});
