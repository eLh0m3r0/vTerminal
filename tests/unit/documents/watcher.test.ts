/** DocumentWatcher: folders that could not be watched are tried again, never given up. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DocumentWatcher,
  nodeWatchFactory,
  type WatchFactory,
} from '../../../src/main/services/documents/watcher';

let dir: string;
let watcher: DocumentWatcher | null = null;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vt-watcher-')));
});
afterEach(() => {
  watcher?.dispose();
  watcher = null;
  rmSync(dir, { recursive: true, force: true });
});

describe('a folder that cannot be watched', () => {
  it('is watched once it exists and the set is given again', async () => {
    const changed: string[] = [];
    const file = join(dir, 'later', 'a.txt');
    const entries = [{ path: file, locations: [file] }];
    watcher = new DocumentWatcher(nodeWatchFactory, (path) => changed.push(path), 10, 60_000);
    watcher.set(entries);
    expect(watcher.watchedDirectories()).toEqual([]);
    mkdirSync(join(dir, 'later'));
    watcher.set(entries);
    expect(watcher.watchedDirectories()).toEqual([join(dir, 'later')]);
    // What happened before it was watched is not known: its documents are read again.
    await vi.waitFor(() => {
      expect(changed).toContain(file);
    });
    changed.length = 0;
    await vi.waitFor(
      () => {
        writeFileSync(file, String(Math.random()));
        expect(changed).toContain(file);
      },
      { timeout: 5000, interval: 100 },
    );
  });

  it('is tried again by itself, also after its watcher failed', async () => {
    const changed: string[] = [];
    let available = false;
    let fail = (): void => undefined;
    let opened = 0;
    const factory: WatchFactory = (_directory, _onEvent, onError) => {
      if (!available) throw new Error('ENOENT');
      opened += 1;
      fail = onError;
      return { close: () => undefined };
    };
    watcher = new DocumentWatcher(factory, (path) => changed.push(path), 1, 20);
    watcher.set([{ path: '/x/a.txt', locations: ['/x/a.txt'] }]);
    expect(opened).toBe(0);
    available = true;
    await vi.waitFor(() => {
      expect(changed).toEqual(['/x/a.txt']);
    });
    expect(opened).toBe(1);
    fail();
    expect(watcher.watchedDirectories()).toEqual([]);
    await vi.waitFor(() => {
      expect(opened).toBe(2);
    });
    expect(watcher.watchedDirectories()).toEqual(['/x']);
  });

  it('is not tried any more when no document needs it', async () => {
    let tries = 0;
    const factory: WatchFactory = () => {
      tries += 1;
      throw new Error('ENOENT');
    };
    watcher = new DocumentWatcher(factory, () => undefined, 1, 10);
    watcher.set([{ path: '/x/a.txt', locations: ['/x/a.txt'] }]);
    watcher.set([]);
    const before = tries;
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(tries).toBe(before);
  });
});
