/**
 * The Replace-swap journal (A6, M8): the decision table for a swap a lost connection
 * interrupted, its execution (nothing is removed unless it is verifiably what the journal
 * recorded; anything uncertain is kept under a visible name), the persisted journal and the
 * notices the user gets. The real interruption over SFTP is tested in
 * tests/integration/ssh/replaceRecovery.test.ts.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FileStat } from '@shared/host/types';
import { HostError } from '@shared/host/types';
import { localEndpoint } from '../../../src/main/services/hosts/localHost';
import {
  applySwapRepair,
  decideSwapRepair,
  fingerprint,
  planSwapRepair,
  sameEntry,
  SwapJournal,
  swapNotice,
  swapThroughBackup,
  type Fingerprint,
  type RepairFs,
  type Swap,
  type SwapOutcome,
} from '../../../src/main/services/hosts/swapJournal';
import { tempSibling, type TreeEndpoint } from '../../../src/main/services/hosts/treeCopy';
import type { Logger } from '../../../src/main/log';
import { tempDir } from './helpers/host';

const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

const file = (size: number, mtimeMs: number): Fingerprint => ({ type: 'file', size, mtimeMs });
const folder = (children: string): Fingerprint => ({
  type: 'directory',
  size: 64,
  mtimeMs: 1,
  children: children.padEnd(64, '0'),
});

const swapOf = (original: Fingerprint, replacement: Fingerprint, temp = true): Swap => ({
  target: '/r/docs',
  backup: '/r/.docs.0a1b2c3d.vterm-old',
  incoming: temp ? '/r/.docs.deadbeef.vterm-tmp' : '/r/src/docs',
  original,
  replacement,
});

describe('fingerprints', () => {
  it('files match by type, size and date; folders by their entry names', () => {
    expect(sameEntry(file(3, 10), file(3, 10))).toBe(true);
    expect(sameEntry(file(3, 10), file(4, 10))).toBe(false);
    expect(sameEntry(file(3, 10), file(3, 11))).toBe(false);
    expect(sameEntry(folder('a'), { ...folder('a'), mtimeMs: 99 })).toBe(true);
    expect(sameEntry(folder('a'), folder('b'))).toBe(false);
    expect(sameEntry(folder('a'), file(64, 1))).toBe(false);
  });

  it('hashes a folder’s sorted entry names', async () => {
    const stat: FileStat = { type: 'directory', size: 0, mtimeMs: 0, mode: 0o755 };
    const a = await fingerprint({ list: () => Promise.resolve(['b', 'a']) }, '/x', stat);
    const b = await fingerprint({ list: () => Promise.resolve(['a', 'b']) }, '/x', stat);
    const c = await fingerprint({ list: () => Promise.resolve(['a']) }, '/x', stat);
    expect(a.children).toHaveLength(64);
    expect(a.children).toBe(b.children);
    expect(a.children).not.toBe(c.children);
  });
});

describe('decision table (A6)', () => {
  const original = folder('old');
  const replacement = folder('new');
  const swap = swapOf(original, replacement);

  it('backup gone: nothing to repair; a verified temp copy next to the target goes', () => {
    expect(decideSwapRepair(swap, { backup: null, target: original, incoming: null })).toEqual({
      action: 'forget',
      incoming: 'none',
    });
    // Never got to the first rename: the original is in place, the complete copy is ours.
    expect(
      decideSwapRepair(swap, { backup: null, target: original, incoming: replacement }),
    ).toEqual({ action: 'forget', incoming: 'discard' });
    // The temp changed since (not what was recorded): kept, visibly.
    expect(
      decideSwapRepair(swap, { backup: null, target: original, incoming: folder('other') }),
    ).toEqual({ action: 'forget', incoming: 'keep' });
    // Nothing at the target either: the complete new version is never removed.
    expect(decideSwapRepair(swap, { backup: null, target: null, incoming: replacement })).toEqual({
      action: 'forget',
      incoming: 'keep',
    });
  });

  it('target missing: the original is restored; a verified temp copy goes', () => {
    expect(decideSwapRepair(swap, { backup: original, target: null, incoming: null })).toEqual({
      action: 'restore',
      incoming: 'none',
    });
    expect(
      decideSwapRepair(swap, { backup: original, target: null, incoming: replacement }),
    ).toEqual({ action: 'restore', incoming: 'discard' });
    expect(
      decideSwapRepair(swap, { backup: original, target: null, incoming: folder('changed') }),
    ).toEqual({ action: 'restore', incoming: 'keep' });
  });

  it('the swap finished: the backup goes only when it is verifiably the original', () => {
    expect(
      decideSwapRepair(swap, { backup: original, target: replacement, incoming: null }),
    ).toEqual({ action: 'removeBackup', incoming: 'none' });
    // A half-removed backup (or anything else at its name) is not the original any more.
    expect(
      decideSwapRepair(swap, { backup: folder('half'), target: replacement, incoming: null }),
    ).toEqual({ action: 'keepBoth', incoming: 'none' });
  });

  it('unsure (something else at the target, or the new item still waiting): keep both', () => {
    expect(
      decideSwapRepair(swap, { backup: original, target: folder('foreign'), incoming: null }),
    ).toEqual({ action: 'keepBoth', incoming: 'none' });
    expect(
      decideSwapRepair(swap, { backup: original, target: replacement, incoming: replacement }),
    ).toEqual({ action: 'keepBoth', incoming: 'keep' });
  });

  it('an incoming item that is not the app’s temp (a moved source) is never touched', () => {
    const move = swapOf(original, replacement, false);
    expect(
      decideSwapRepair(move, { backup: original, target: null, incoming: replacement }),
    ).toEqual({ action: 'restore', incoming: 'none' });
    expect(
      decideSwapRepair(move, { backup: original, target: replacement, incoming: replacement }),
    ).toEqual({ action: 'keepBoth', incoming: 'none' });
  });

  it('files are compared by size and date', () => {
    const fileSwap = swapOf(file(3, 100), file(5, 200));
    expect(
      decideSwapRepair(fileSwap, { backup: file(3, 100), target: file(5, 200), incoming: null }),
    ).toEqual({ action: 'removeBackup', incoming: 'none' });
    expect(
      decideSwapRepair(fileSwap, { backup: file(3, 100), target: file(5, 201), incoming: null }),
    ).toEqual({ action: 'keepBoth', incoming: 'none' });
  });
});

// ---------------------------------------------------------------------------------------------

let dir: string;
beforeEach(() => {
  dir = tempDir('vt-swap-');
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The local file system as a repair's view. */
const localRepair: RepairFs = {
  lstat: (path) =>
    localEndpoint.lstat(path).catch((error: unknown) => {
      if (error instanceof HostError && error.code === 'not-found') return null;
      throw error;
    }),
  rename: (from, to) => localEndpoint.rename(from, to),
  removeTree: (path) => localEndpoint.removeTree(path),
  list: (path) => localEndpoint.list(path),
};

/** A folder `name` in `dir` holding `files`; returns its path. */
function tree(name: string, files: Record<string, string>): string {
  const path = join(dir, name);
  mkdirSync(path, { recursive: true });
  for (const [file, content] of Object.entries(files)) writeFileSync(join(path, file), content);
  return path;
}

async function printOf(path: string): Promise<Fingerprint> {
  return fingerprint(localEndpoint, path, await localEndpoint.lstat(path));
}

/** A swap of `docs` recorded from what is on disk now (target `docs`, temp new copy). */
async function recorded(): Promise<Swap> {
  const target = tree('docs', { 'old.txt': 'OLD' });
  const incoming = tempSibling(target);
  tree(incoming.slice(dir.length + 1), { 'new.txt': 'NEW' });
  return {
    target,
    backup: tempSibling(target, 'old'),
    incoming,
    original: await printOf(target),
    replacement: await printOf(incoming),
  };
}

describe('carrying out a repair', () => {
  it('restores the original and removes the verified new copy', async () => {
    const swap = await recorded();
    await localEndpoint.rename(swap.target, swap.backup); // the link died here
    const outcome = await applySwapRepair(
      localRepair,
      swap,
      await planSwapRepair(localRepair, swap),
    );
    expect(outcome).toEqual({ result: 'restored', target: swap.target });
    expect(readdirSync(dir)).toEqual(['docs']);
    expect(readFileSync(join(swap.target, 'old.txt'), 'utf8')).toBe('OLD');
  });

  it('keeps both under visible names when it cannot tell', async () => {
    const swap = await recorded();
    await localEndpoint.rename(swap.target, swap.backup);
    tree('docs', { 'someone-else.txt': 'X' }); // a new "docs" appeared meanwhile
    const outcome = await applySwapRepair(
      localRepair,
      swap,
      await planSwapRepair(localRepair, swap),
    );
    expect(outcome).toEqual({
      result: 'keptBackup',
      target: swap.target,
      backup: join(dir, 'docs (vTerminal backup)'),
      kept: join(dir, 'docs (vTerminal new version)'),
    });
    expect(readdirSync(dir).sort()).toEqual([
      'docs',
      'docs (vTerminal backup)',
      'docs (vTerminal new version)',
    ]);
    expect(readFileSync(join(dir, 'docs (vTerminal backup)', 'old.txt'), 'utf8')).toBe('OLD');
    expect(readFileSync(join(dir, 'docs (vTerminal new version)', 'new.txt'), 'utf8')).toBe('NEW');
  });

  it('removes the backup of a finished swap; a changed backup is kept instead', async () => {
    const swap = await recorded();
    await localEndpoint.rename(swap.target, swap.backup);
    await localEndpoint.rename(swap.incoming, swap.target);
    expect(
      await applySwapRepair(localRepair, swap, await planSwapRepair(localRepair, swap)),
    ).toEqual({ result: 'removedBackup', target: swap.target });
    expect(readdirSync(dir)).toEqual(['docs']);

    const again = await recorded();
    await localEndpoint.rename(again.target, again.backup);
    await localEndpoint.rename(again.incoming, again.target);
    writeFileSync(join(again.backup, 'added.txt'), 'later');
    const outcome = await applySwapRepair(
      localRepair,
      again,
      await planSwapRepair(localRepair, again),
    );
    expect(outcome?.result).toBe('keptBackup');
    expect(existsSync(join(dir, 'docs (vTerminal backup)', 'added.txt'))).toBe(true);
  });
});

describe('swapThroughBackup with a journal', () => {
  function journaled(): { endpoint: TreeEndpoint; journal: SwapJournal; file: string } {
    const file = join(dir, 'journal.json');
    const journal = new SwapJournal(file, silentLogger, () => undefined);
    return { endpoint: { ...localEndpoint, swaps: journal.forHost('ssh:h') }, journal, file };
  }

  it('records the swap before the first rename and forgets it once the backup is gone', async () => {
    const swap = await recorded();
    const { endpoint, file } = journaled();
    const seen: unknown[] = [];
    const watching: TreeEndpoint = {
      ...endpoint,
      rename: async (from, to) => {
        seen.push(JSON.parse(readFileSync(file, 'utf8')));
        await endpoint.rename(from, to);
      },
    };
    await swapThroughBackup(
      watching,
      { path: swap.incoming, stat: await localEndpoint.lstat(swap.incoming) },
      { path: swap.target, stat: await localEndpoint.lstat(swap.target) },
      swap.backup,
    );
    expect(seen[0]).toMatchObject({
      version: 1,
      entries: [
        {
          host: 'ssh:h',
          target: swap.target,
          backup: swap.backup,
          incoming: swap.incoming,
          original: swap.original,
          replacement: swap.replacement,
        },
      ],
    });
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, entries: [] });
    expect(readFileSync(join(swap.target, 'new.txt'), 'utf8')).toBe('NEW');
  });

  it('keeps the entry when the backup cannot be shown to be gone', async () => {
    const swap = await recorded();
    const { endpoint, journal } = journaled();
    const lost = new HostError('unavailable', 'connection lost');
    let renames = 0;
    const dying: TreeEndpoint = {
      ...endpoint,
      rename: async (from, to) => {
        renames += 1;
        if (renames > 1) throw lost; // after the first rename the link is gone
        await endpoint.rename(from, to);
      },
      lstat: () => Promise.reject(lost),
    };
    await expect(
      swapThroughBackup(
        dying,
        { path: swap.incoming, stat: await localEndpoint.lstat(swap.incoming) },
        { path: swap.target, stat: await localEndpoint.lstat(swap.target) },
        swap.backup,
      ),
    ).rejects.toBe(lost);
    const host = journal.forHost('ssh:h');
    expect(host.pending()).toBe(true);
    expect(host.owns(swap.backup)).toBe(true);
    expect(host.owns(swap.incoming)).toBe(true);
    // The next connection (here: the local disk again) repairs it.
    await host.repair(localRepair);
    expect(host.pending()).toBe(false);
    expect(readdirSync(dir).sort()).toEqual(['docs', 'journal.json']);
    expect(readFileSync(join(swap.target, 'old.txt'), 'utf8')).toBe('OLD');
  });
});

describe('the persisted journal', () => {
  it('survives a restart, skips entries that do not name an own backup, reports outcomes', async () => {
    const swap = await recorded();
    const file = join(dir, 'journal.json');
    new SwapJournal(file, silentLogger, () => undefined).forHost('ssh:h').begin(swap);
    await localEndpoint.rename(swap.target, swap.backup); // then the app stopped
    const stored = JSON.parse(readFileSync(file, 'utf8')) as { entries: object[] };
    const foreign = { ...stored.entries[0], id: 'x', backup: '/etc/passwd' };
    writeFileSync(file, JSON.stringify({ version: 1, entries: [...stored.entries, foreign] }));

    const outcomes: [string, SwapOutcome][] = [];
    const restarted = new SwapJournal(file, silentLogger, (host, outcome) =>
      outcomes.push([host, outcome]),
    );
    restarted.load();
    expect(restarted.forHost('ssh:other').pending()).toBe(false);
    const host = restarted.forHost('ssh:h');
    expect(host.pending()).toBe(true);
    await host.repair(localRepair);
    expect(outcomes).toEqual([['ssh:h', { result: 'restored', target: swap.target }]]);
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ version: 1, entries: [] });
    expect(readdirSync(dir).sort()).toEqual(['docs', 'journal.json']);
  });

  it('a lost connection during the repair keeps every entry for the next one', async () => {
    const swap = await recorded();
    const journal = new SwapJournal(null, silentLogger, () => undefined);
    const host = journal.forHost('ssh:h');
    host.begin(swap).settle(false);
    const lost = new HostError('unavailable', 'gone');
    await host.repair({ ...localRepair, lstat: () => Promise.reject(lost) });
    expect(host.pending()).toBe(true);
  });

  it('never repairs a swap still in progress (whatever connection asks)', async () => {
    const swap = await recorded();
    const host = new SwapJournal(null, silentLogger, () => undefined).forHost('ssh:h');
    const record = host.begin(swap);
    expect(host.pending()).toBe(false);
    expect(host.owns(swap.incoming)).toBe(true);
    await host.repair(localRepair);
    // Untouched: before its first rename the new copy and the original are both in place.
    expect(readdirSync(dir).sort()).toEqual([basename(swap.incoming), 'docs'].sort());
    record.settle(false);
    expect(host.pending()).toBe(true);
  });

  it('refuses to record a backup that is not the target’s own sibling', () => {
    const host = new SwapJournal(null, silentLogger, () => undefined).forHost('ssh:h');
    const swap = swapOf(file(1, 1), file(2, 2));
    expect(() => host.begin({ ...swap, backup: '/elsewhere/.docs.0a1b2c3d.vterm-old' })).toThrow(
      HostError,
    );
    expect(() => host.begin({ ...swap, backup: '/r/docs-old' })).toThrow(HostError);
  });
});

describe('notices', () => {
  it('names the item, the host and where things were kept', () => {
    const target = '/srv/app/docs';
    expect(swapNotice({ result: 'restored', target }, 'box')).toEqual({
      level: 'warning',
      key: 'explorer.recovery.restored',
      params: { name: 'docs', host: 'box' },
    });
    expect(
      swapNotice(
        { result: 'restored', target, kept: '/srv/app/docs (vTerminal new version)' },
        'box',
      ),
    ).toMatchObject({
      key: 'explorer.recovery.restoredKeptNew',
      params: { kept: 'docs (vTerminal new version)' },
    });
    expect(swapNotice({ result: 'removedBackup', target }, 'box')).toMatchObject({
      level: 'info',
      key: 'explorer.recovery.removedBackup',
    });
    expect(
      swapNotice(
        { result: 'keptBackup', target, backup: '/srv/app/docs (vTerminal backup)' },
        'box',
      ),
    ).toMatchObject({
      key: 'explorer.recovery.keptBackup',
      params: { backup: 'docs (vTerminal backup)' },
    });
    expect(
      swapNotice({ result: 'keptBackup', target, backup: '/srv/app/b', kept: '/srv/app/k' }, 'box'),
    ).toMatchObject({
      key: 'explorer.recovery.keptBackupAndNew',
      params: { backup: 'b', kept: 'k' },
    });
    expect(swapNotice({ result: 'unchanged', target, kept: '/srv/app/k' }, 'box')).toMatchObject({
      key: 'explorer.recovery.keptNew',
      params: { kept: 'k' },
    });
    expect(
      swapNotice({ result: 'keptLeftover', target: '/srv/app/.x.0a1b2c3d.vterm-tmp' }, 'box'),
    ).toMatchObject({
      key: 'explorer.recovery.keptLeftover',
      params: { host: 'box', path: '/srv/app/.x.0a1b2c3d.vterm-tmp' },
    });
  });
});
