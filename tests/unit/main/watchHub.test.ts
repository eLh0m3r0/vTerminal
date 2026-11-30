import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RootStatus } from '@shared/explorer/types';
import { RootWatchers } from '../../../src/main/services/fs/rootWatchers';
import { WatchHub } from '../../../src/main/services/fs/watchHub';
import { tempDir, testHost } from './helpers/host';

const host = testHost();
let dir: string;
let root: string;
let hub: WatchHub;
let changed: string[][];
let statuses: RootStatus[];

async function until(condition: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 250));

/**
 * FSEvents streams start asynchronously: a write right after (re)starting a watcher may go
 * unreported. Writes `path` until the hub reports it — the stream is live afterwards.
 */
async function writeUntilReported(path: string): Promise<void> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    writeFileSync(path, 'x');
    const reported = Date.now() + 1000;
    while (Date.now() < reported) {
      if (changed.flat().includes(path)) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    if (Date.now() > deadline) throw new Error(`no event for ${path}`);
  }
}

beforeEach(async () => {
  dir = tempDir('vt-watch-');
  root = join(dir, 'project');
  mkdirSync(join(root, 'src'), { recursive: true });
  hub = new WatchHub(new RootWatchers(), 40);
  changed = [];
  statuses = [];
  const status = await hub.watch('ws', host, root, {
    changed: (paths) => changed.push(paths),
    root: (next) => statuses.push(next),
  });
  expect(status).toEqual({ kind: 'ok' });
  await writeUntilReported(join(root, '.warm-up'));
  changed.length = 0;
});

afterEach(() => {
  hub.dispose();
  rmSync(dir, { recursive: true, force: true });
});

describe('WatchHub', () => {
  it('reports changes below the root in debounced batches', async () => {
    for (let i = 0; i < 30; i += 1) writeFileSync(join(root, 'src', `f${i}.ts`), String(i));
    await until(() => changed.flat().includes(join(root, 'src', 'f29.ts')), 'change events');
    expect(changed.flat()).toContain(join(root, 'src', 'f0.ts'));
    // A burst of writes arrives in far fewer batches than writes (FSEvents + debounce).
    expect(changed.length).toBeLessThan(15);
  });

  it('an unwatch while the watch is still starting is not lost (no leaked stream)', async () => {
    const roots = new RootWatchers();
    const local = new WatchHub(roots, 40);
    const events = { changed: () => undefined, root: () => undefined };
    try {
      // Hidden right after it was shown: unwatch arrives while watch awaits the root's identity.
      const pending = local.watch('other', host, root, events);
      local.unwatch('other');
      expect(await pending).toEqual({ kind: 'ok' });
      expect(roots.watchedRoots()).toEqual([]);
      // Two overlapping watch calls for one workspace start one stream; one unwatch ends it.
      const first = local.watch('twice', host, root, events);
      const second = local.watch('twice', host, root, events);
      expect(await Promise.all([first, second])).toEqual([{ kind: 'ok' }, { kind: 'ok' }]);
      expect(roots.watchedRoots()).toHaveLength(1);
      local.unwatch('twice');
      expect(roots.watchedRoots()).toEqual([]);
    } finally {
      local.dispose();
      roots.dispose();
    }
  });

  it('is idempotent for the same root and stops on unwatch', async () => {
    await hub.watch('ws', host, root, { changed: () => undefined, root: () => undefined });
    hub.unwatch('ws');
    writeFileSync(join(root, 'late.txt'), 'x');
    await settle();
    expect(changed.flat()).not.toContain(join(root, 'late.txt'));
  });

  it('notices a renamed root and where it went', async () => {
    renameSync(root, join(dir, 'renamed'));
    await until(() => statuses.length > 0, 'root status');
    expect(statuses.at(-1)).toEqual({ kind: 'moved', path: join(dir, 'renamed') });
  });

  it('notices a deleted root and resumes when it comes back', async () => {
    rmSync(root, { recursive: true });
    await until(() => statuses.some((s) => s.kind === 'missing'), 'missing status');
    mkdirSync(root);
    await until(() => statuses.at(-1)?.kind === 'ok', 'root back');
    expect(changed.flat()).toContain(root);
    await writeUntilReported(join(root, 'again.txt'));
  });

  it('reports a missing root right away', async () => {
    const status = await hub.watch('other', host, join(dir, 'nope'), {
      changed: () => undefined,
      root: () => undefined,
    });
    expect(status).toEqual({ kind: 'missing' });
  });
});
