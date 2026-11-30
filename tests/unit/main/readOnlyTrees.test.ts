/**
 * Review round 3, N2 + N10: copies and downloads of read-only trees (a cloned repository's
 * `.git/objects`, a Go module cache, 0555 folders, 0444 files) work — metadata is written before
 * the modes that would forbid it — and a copy is built under a hidden temporary name and renamed
 * into place only when complete: a failed or cancelled copy never leaves a partial tree under the
 * real name, and its rollback removes what it made whatever modes it already applied.
 */
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  utimesSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { localEndpoint } from '../../../src/main/services/hosts/localHost';
import {
  copyTree,
  STALE_TEMP_MS,
  type TreeEndpoint,
} from '../../../src/main/services/hosts/treeCopy';
import { evilSftp, treeOf, type EvilNode } from '../ssh/helpers/evilSftp';
import { tempDir, testHost } from './helpers/host';

const host = testHost();
const quarantined = (path: string): boolean => {
  try {
    execFileSync('xattr', ['-p', 'com.apple.quarantine', path], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
};

/** Everything in `dir`, recursively made writable again (so the temp dir can be removed). */
function unlock(dir: string): void {
  if (!existsSync(dir)) return;
  execFileSync('chmod', ['-R', 'u+rwx', dir]);
}

let dir: string;
beforeEach(() => {
  dir = tempDir('vt-readonly-');
});
afterEach(() => {
  unlock(dir);
  rmSync(dir, { recursive: true, force: true });
});

/** A repository-like tree: read-only objects in read-only folders, nested. */
function readOnlyTree(root: string): void {
  mkdirSync(join(root, '.git', 'objects', 'ab'), { recursive: true });
  writeFileSync(join(root, '.git', 'objects', 'ab', 'cdef'), 'blob');
  writeFileSync(join(root, 'README.md'), 'readme');
  execFileSync('xattr', ['-w', 'com.vterminal.test', 'x', join(root, 'README.md')]);
  chmodSync(join(root, '.git', 'objects', 'ab', 'cdef'), 0o444);
  chmodSync(join(root, 'README.md'), 0o444);
  chmodSync(join(root, '.git', 'objects', 'ab'), 0o555);
  chmodSync(join(root, '.git', 'objects'), 0o555);
  chmodSync(root, 0o555);
}

describe('read-only trees', () => {
  it('a local copy of a read-only repository keeps its modes and metadata', async () => {
    const source = join(dir, 'repo');
    mkdirSync(source);
    readOnlyTree(source);
    await host.fs.copy(source, join(dir, 'copy'));
    expect(readFileSync(join(dir, 'copy', '.git', 'objects', 'ab', 'cdef'), 'utf8')).toBe('blob');
    expect(statSync(join(dir, 'copy')).mode & 0o777).toBe(0o555);
    expect(statSync(join(dir, 'copy', '.git', 'objects', 'ab')).mode & 0o777).toBe(0o555);
    expect(statSync(join(dir, 'copy', 'README.md')).mode & 0o777).toBe(0o444);
    expect(
      execFileSync('xattr', ['-p', 'com.vterminal.test', join(dir, 'copy', 'README.md')], {
        encoding: 'utf8',
      }),
    ).toBe('x\n');
    expect(readdirSync(dir).sort()).toEqual(['copy', 'repo']);
  });

  it('a download of a read-only tree from the server works and is quarantined everywhere', async () => {
    const nodes: Record<string, EvilNode> = {
      '/srv/repo': { type: 'dir', names: ['.git', 'README.md'], mode: 0o555 },
      '/srv/repo/README.md': { type: 'file', data: 'readme', mode: 0o444 },
      '/srv/repo/.git': { type: 'dir', names: ['objects'], mode: 0o555 },
      '/srv/repo/.git/objects': { type: 'dir', names: ['cdef'], mode: 0o555 },
      '/srv/repo/.git/objects/cdef': { type: 'file', data: 'blob', mode: 0o444 },
    };
    const fs = await evilSftp(treeOf(nodes));
    await fs.exportLocal('/srv/repo', join(dir, 'repo'));
    for (const path of ['repo', 'repo/README.md', 'repo/.git', 'repo/.git/objects/cdef'])
      expect(quarantined(join(dir, path))).toBe(true);
    expect(statSync(join(dir, 'repo', '.git', 'objects')).mode & 0o777).toBe(0o555);
    expect(statSync(join(dir, 'repo', 'README.md')).mode & 0o777).toBe(0o444);
    expect(readdirSync(dir)).toEqual(['repo']);
  });

  it('a failed download leaves nothing under the real name, and no temp files', async () => {
    // Read-only folders first, then a file the server fails to deliver.
    const nodes: Record<string, EvilNode> = {
      '/srv/pkg': { type: 'dir', names: ['a', 'z.bin'], mode: 0o555 },
      '/srv/pkg/a': { type: 'dir', names: ['inner.txt'], mode: 0o000 },
      '/srv/pkg/a/inner.txt': { type: 'file', data: 'x', mode: 0o000 },
      '/srv/pkg/z.bin': { type: 'file', data: 'never', reads: 'fail' },
    };
    const fs = await evilSftp(treeOf(nodes));
    await expect(fs.exportLocal('/srv/pkg', join(dir, 'pkg'))).rejects.toBeDefined();
    expect(readdirSync(dir)).toEqual([]);
  });

  it('a failure after folders got their read-only modes is still rolled back completely', async () => {
    const source = join(dir, 'src');
    mkdirSync(join(source, 'deep', 'deeper'), { recursive: true });
    writeFileSync(join(source, 'deep', 'deeper', 'f.txt'), 'f');
    chmodSync(join(source, 'deep', 'deeper'), 0o555);
    chmodSync(join(source, 'deep'), 0o555);
    const out = join(dir, 'out');
    mkdirSync(out);
    // The finishing step of the outermost folder fails — after the inner ones were made 0555.
    const target: TreeEndpoint = {
      ...localEndpoint,
      copyMetadata: async (from, to) => {
        if (from === source) throw new Error('metadata refused');
        await localEndpoint.copyMetadata?.(from, to);
      },
    };
    await expect(copyTree(target, source, target, join(out, 'copy'))).rejects.toThrow(
      'metadata refused',
    );
    expect(readdirSync(out)).toEqual([]);
  });

  it('a read-only folder can be replaced, and the replacement is read-only again', async () => {
    const source = join(dir, 'new');
    mkdirSync(source);
    readOnlyTree(source);
    const old = join(dir, 'old');
    mkdirSync(join(old, 'keep'), { recursive: true });
    chmodSync(join(old, 'keep'), 0o555);
    chmodSync(old, 0o555);
    await host.fs.copy(source, old, { overwrite: true });
    expect(readdirSync(old).sort()).toEqual(['.git', 'README.md']);
    expect(statSync(old).mode & 0o777).toBe(0o555);
    expect(readdirSync(dir).sort()).toEqual(['new', 'old']);
  });

  it('a read-only folder can be renamed and moved (macOS needs owner write for that)', async () => {
    const folder = join(dir, 'locked');
    mkdirSync(folder);
    readOnlyTree(folder);
    mkdirSync(join(dir, 'into'));
    await host.fs.rename(folder, join(dir, 'renamed'));
    expect(statSync(join(dir, 'renamed')).mode & 0o777).toBe(0o555);
    await host.fs.rename(join(dir, 'renamed'), join(dir, 'into', 'moved'));
    expect(statSync(join(dir, 'into', 'moved')).mode & 0o777).toBe(0o555);
    expect(readFileSync(join(dir, 'into', 'moved', 'README.md'), 'utf8')).toBe('readme');
    expect(readdirSync(dir).sort()).toEqual(['into']);
  });

  it('a cancelled copy never shows up under the real name', async () => {
    const source = join(dir, 'big');
    mkdirSync(source);
    writeFileSync(join(source, 'data.bin'), Buffer.alloc(32 * 1024 * 1024, 1));
    const out = join(dir, 'out');
    mkdirSync(out);
    const controller = new AbortController();
    const seen: string[][] = [];
    const copy = host.fs.copy(source, join(out, 'big'), {
      signal: controller.signal,
      onProgress: () => {
        seen.push(readdirSync(out));
        controller.abort();
      },
    });
    await expect(copy).rejects.toMatchObject({ code: 'aborted' });
    expect(seen.flat()).not.toContain('big');
    expect(readdirSync(out)).toEqual([]);
  });
});

describe('leftovers of a cut-short copy', () => {
  it('the next copy into the folder removes old hidden temp trees of our naming, nothing else', async () => {
    const source = join(dir, 'src');
    mkdirSync(source);
    writeFileSync(join(source, 'a.txt'), 'a');
    const out = join(dir, 'out');
    mkdirSync(out);
    const old = new Date(Date.now() - STALE_TEMP_MS - 60_000);
    const staleName = '.pkg.0123abcd.vterm-tmp';
    mkdirSync(join(out, staleName, 'deep'), { recursive: true });
    writeFileSync(join(out, staleName, 'deep', 'f'), 'half');
    utimesSync(join(out, staleName), old, old);
    const youngName = '.young.0123abcd.vterm-tmp'; // maybe another copy still running
    mkdirSync(join(out, youngName));
    const lookalikes = [
      '.x.vterm-tmp',
      '.x.0123abcd.vterm-old',
      'x.0123abcd.vterm-tmp',
      '.x.0123ABCD.vterm-tmp',
    ];
    for (const name of lookalikes) {
      writeFileSync(join(out, name), 'mine');
      utimesSync(join(out, name), old, old);
    }
    // A link of our naming is not followed and not touched.
    const keep = join(dir, 'keep');
    mkdirSync(keep);
    writeFileSync(join(keep, 'precious'), 'p');
    symlinkSync(keep, join(out, '.link.0123abcd.vterm-tmp'));

    await copyTree(localEndpoint, source, localEndpoint, join(out, 'copy'));

    expect(readdirSync(out, { withFileTypes: false }).sort()).toEqual(
      ['.link.0123abcd.vterm-tmp', youngName, 'copy', ...lookalikes].sort(),
    );
    expect(readFileSync(join(keep, 'precious'), 'utf8')).toBe('p');
  });
});
