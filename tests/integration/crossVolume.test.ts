/**
 * Moves and copies between two volumes: a tiny APFS disk image is attached (hidden from
 * Finder, `-nobrowse`) for the duration of the test and detached afterwards.
 */
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testHost } from '../unit/main/helpers/host';
import { detachImage } from '../unit/main/helpers/volume';

const host = testHost();

let dir: string;
let mount: string;

beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vt-volume-')));
  mount = join(dir, 'mnt');
  execFileSync('/usr/bin/hdiutil', [
    'create',
    '-size',
    '32m',
    '-fs',
    'APFS',
    '-volname',
    'vtvol',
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

describe('across volumes', () => {
  it('runs on two different devices', () => {
    expect(statSync(mount).dev).not.toBe(statSync(dir).dev);
  });

  it('moves a folder by copying then removing the original', async () => {
    const source = join(dir, 'tree');
    mkdirSync(join(source, 'deep'), { recursive: true });
    writeFileSync(join(source, 'deep', 'data.bin'), Buffer.alloc(2 * 1024 * 1024, 7));
    let bytes = 0;
    await host.fs.rename(source, join(mount, 'tree'), {
      onProgress: (progress) => {
        bytes = progress.bytes;
      },
    });
    expect(existsSync(source)).toBe(false);
    expect(readFileSync(join(mount, 'tree', 'deep', 'data.bin')).length).toBe(2 * 1024 * 1024);
    // Copied (no rename across volumes): the progress ends at the full size.
    expect(bytes).toBe(2 * 1024 * 1024);
  });

  it('cancels a streamed copy and removes the partial result', async () => {
    const big = join(dir, 'big.bin');
    writeFileSync(big, Buffer.alloc(16 * 1024 * 1024, 1));
    const controller = new AbortController();
    const copying = host.fs.copy(big, join(mount, 'big.bin'), {
      signal: controller.signal,
      onProgress: () => {
        controller.abort();
      },
    });
    await expect(copying).rejects.toMatchObject({ code: 'aborted' });
    expect(existsSync(join(mount, 'big.bin'))).toBe(false);
    expect(existsSync(big)).toBe(true);
  });
});
