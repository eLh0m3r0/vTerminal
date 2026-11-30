import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostError, type HostErrorCode } from '@shared/host/types';
import { testHost } from './helpers/host';

/** Edge cases of LocalHost's mutating fs operations (the basics are in localHostOps.test.ts). */
const host = testHost();
const localMkdir = (path: string): Promise<void> => host.fs.mkdir(path);
const localRemove = (path: string): Promise<void> => host.fs.remove(path, { recursive: true });
const localRename = (from: string, to: string): Promise<void> => host.fs.rename(from, to);

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vt-ops-')));
});
afterEach(() => {
  chmodSync(dir, 0o755);
  rmSync(dir, { recursive: true, force: true });
});

async function failure(promise: Promise<unknown>): Promise<HostErrorCode> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(HostError);
  return (error as HostError).code;
}

describe('mkdir / remove', () => {
  it('creates one directory and refuses existing ones or missing parents', async () => {
    await localMkdir(join(dir, 'a'));
    expect(statSync(join(dir, 'a')).isDirectory()).toBe(true);
    expect(await failure(localMkdir(join(dir, 'a')))).toBe('exists');
    expect(await failure(localMkdir(join(dir, 'x', 'y')))).toBe('not-found');
  });

  it('removes trees permanently and reports missing paths', async () => {
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(join(dir, 'a', 'b', 'f'), 'x');
    await localRemove(join(dir, 'a'));
    expect(existsSync(join(dir, 'a'))).toBe(false);
    expect(await failure(localRemove(join(dir, 'a')))).toBe('not-found');
  });

  it('removes a symlink, not its target', async () => {
    writeFileSync(join(dir, 'target'), 'keep');
    symlinkSync(join(dir, 'target'), join(dir, 'link'));
    await localRemove(join(dir, 'link'));
    expect(readFileSync(join(dir, 'target'), 'utf8')).toBe('keep');
  });

  it('maps a read-only directory to permission-denied', async () => {
    mkdirSync(join(dir, 'ro'));
    chmodSync(join(dir, 'ro'), 0o555);
    try {
      expect(await failure(localMkdir(join(dir, 'ro', 'x')))).toBe('permission-denied');
    } finally {
      chmodSync(join(dir, 'ro'), 0o755);
    }
  });
});

describe('rename', () => {
  it('moves entries and never replaces an existing destination', async () => {
    writeFileSync(join(dir, 'a'), 'A');
    writeFileSync(join(dir, 'b'), 'B');
    expect(await failure(localRename(join(dir, 'a'), join(dir, 'b')))).toBe('exists');
    expect(readFileSync(join(dir, 'b'), 'utf8')).toBe('B');
    mkdirSync(join(dir, 'sub'));
    await localRename(join(dir, 'a'), join(dir, 'sub', 'a'));
    expect(readFileSync(join(dir, 'sub', 'a'), 'utf8')).toBe('A');
    expect(existsSync(join(dir, 'a'))).toBe(false);
  });

  it('allows a case-only rename of the same entry', async () => {
    writeFileSync(join(dir, 'readme.md'), 'x');
    await localRename(join(dir, 'readme.md'), join(dir, 'README.md'));
    expect(readFileSync(join(dir, 'README.md'), 'utf8')).toBe('x');
  });

  it('refuses to move a folder into itself', async () => {
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    expect(await failure(localRename(join(dir, 'a'), join(dir, 'a', 'b', 'a')))).toBe(
      'invalid-argument',
    );
  });

  it('handles very long names', async () => {
    const long = `${'n'.repeat(250)}.txt`;
    writeFileSync(join(dir, 'short'), 'x');
    await localRename(join(dir, 'short'), join(dir, long));
    expect(existsSync(join(dir, long))).toBe(true);
    expect(await failure(localRename(join(dir, long), join(dir, `${'n'.repeat(300)}`)))).toBe(
      'invalid-argument',
    );
  });
});

describe('copy', () => {
  it('copies trees with modes, times and symlinks as links', async () => {
    mkdirSync(join(dir, 'src', 'deep'), { recursive: true });
    writeFileSync(join(dir, 'src', 'deep', 'run.sh'), '#!/bin/sh\n');
    chmodSync(join(dir, 'src', 'deep', 'run.sh'), 0o755);
    utimesSync(join(dir, 'src', 'deep', 'run.sh'), 1000, 1000);
    symlinkSync('deep/run.sh', join(dir, 'src', 'link'));
    let bytes = 0;
    await host.fs.copy(join(dir, 'src'), join(dir, 'dst'), {
      onProgress: (progress) => {
        bytes = progress.bytes;
      },
    });
    expect(readFileSync(join(dir, 'dst', 'deep', 'run.sh'), 'utf8')).toBe('#!/bin/sh\n');
    expect(statSync(join(dir, 'dst', 'deep', 'run.sh')).mode & 0o777).toBe(0o755);
    expect(Math.round(statSync(join(dir, 'dst', 'deep', 'run.sh')).mtimeMs / 1000)).toBe(1000);
    expect(lstatSync(join(dir, 'dst', 'link')).isSymbolicLink()).toBe(true);
    expect(readlinkSync(join(dir, 'dst', 'link'))).toBe('deep/run.sh');
    expect(bytes).toBe(10);
  });

  it('refuses existing destinations and copies into the own subtree', async () => {
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    writeFileSync(join(dir, 'f'), 'x');
    writeFileSync(join(dir, 'g'), 'y');
    expect(await failure(host.fs.copy(join(dir, 'f'), join(dir, 'g')))).toBe('exists');
    expect(await failure(host.fs.copy(join(dir, 'a'), join(dir, 'a', 'b', 'a')))).toBe(
      'invalid-argument',
    );
    expect(existsSync(join(dir, 'a', 'b', 'a'))).toBe(false);
    expect(await failure(host.fs.copy(join(dir, 'missing'), join(dir, 'h')))).toBe('not-found');
  });

  it('cancels and leaves nothing half-copied behind', async () => {
    mkdirSync(join(dir, 'src'));
    for (let i = 0; i < 20; i += 1) writeFileSync(join(dir, 'src', `f${i}`), 'x');
    const controller = new AbortController();
    const code = await failure(
      host.fs.copy(join(dir, 'src'), join(dir, 'dst'), {
        signal: controller.signal,
        // The first report comes after the first file; the rest must not be copied.
        onProgress: () => {
          controller.abort();
        },
      }),
    );
    expect(code).toBe('aborted');
    expect(existsSync(join(dir, 'dst'))).toBe(false);
  });

  it('reports unreadable sources per error code and cleans up', async () => {
    mkdirSync(join(dir, 'src'));
    writeFileSync(join(dir, 'src', 'secret'), 'x');
    chmodSync(join(dir, 'src', 'secret'), 0o000);
    try {
      expect(await failure(host.fs.copy(join(dir, 'src'), join(dir, 'dst')))).toBe(
        'permission-denied',
      );
      expect(existsSync(join(dir, 'dst'))).toBe(false);
    } finally {
      chmodSync(join(dir, 'src', 'secret'), 0o644);
    }
  });
});

describe('watch', () => {
  it('reports changed paths below the root recursively', async () => {
    mkdirSync(join(dir, 'a', 'b'), { recursive: true });
    const seen: string[] = [];
    const watcher = host.watch(
      dir,
      (paths) => {
        seen.push(...paths);
      },
      () => undefined,
    );
    try {
      // A fresh FSEvents stream starts asynchronously and may miss the very first writes:
      // write until it reports (event-driven, generous deadline).
      const deadline = Date.now() + 20_000;
      while (!seen.includes(join(dir, 'a', 'b', 'new.txt')) && Date.now() < deadline) {
        writeFileSync(join(dir, 'a', 'b', 'new.txt'), 'x');
        const next = Date.now() + 1000;
        while (!seen.includes(join(dir, 'a', 'b', 'new.txt')) && Date.now() < next)
          await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(seen).toContain(join(dir, 'a', 'b', 'new.txt'));
    } finally {
      watcher.close();
    }
  });
});
