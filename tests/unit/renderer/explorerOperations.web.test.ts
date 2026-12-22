/**
 * Explorer operations (features/explorer/operations.ts) against a stubbed preload bridge: what
 * the renderer asks main for and what it tells the user afterwards.
 *
 * - Uploads never move (A4): a ⌘-drop from Finder or the paste of a cut into a remote tree asks
 *   main for a plain import (no `move`) and reports "Uploaded"; locally ⌘ still moves.
 * - A Replace on a host without a Trash (SSH: the old item is gone for good) offers no Undo
 *   and leaves nothing in the undo history (A7); a local Replace (Trash) offers Undo, which
 *   asks main to put the replaced item back.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { LOCAL_CAPABILITIES, REMOTE_CAPABILITIES } from '@shared/host/capabilities';
import { createTranslator } from '@shared/i18n';
import type { IpcResult } from '@shared/ipc/define';
import type {
  DirListing,
  PathResult,
  TransferItemResult,
  TransferRequest,
  TransferResult,
} from '@shared/explorer/types';
// Types only: the modules themselves are imported once the bridge is stubbed (see beforeAll).
import type * as Operations from '../../../src/renderer/features/explorer/operations';
import type * as ExplorerStore from '../../../src/renderer/features/explorer/store';
import type * as UiStore from '../../../src/renderer/store/ui';

const ok = <T>(value: T): Promise<IpcResult<T>> => Promise.resolve({ ok: true, value });

/** The calls main would receive, and what it answers. */
const calls = {
  transfers: [] as TransferRequest[],
  restoreReplaced: [] as { workspaceId: string; paths: string[] }[],
  deleted: [] as string[][],
};
let nextTransfer: (request: TransferRequest) => TransferResult = () => ({
  items: [],
  cancelled: false,
});
let systemClipboard: string[] = [];

const explorerBridge = {
  list: (_workspaceId: string, path: string) =>
    ok<DirListing>({ path, entries: [], dates: 'none' }),
  transfer: (request: TransferRequest) => {
    calls.transfers.push(request);
    return ok(nextTransfer(request));
  },
  restoreReplaced: (workspaceId: string, paths: string[]) => {
    calls.restoreReplaced.push({ workspaceId, paths });
    return ok<PathResult[]>(paths.map((path) => ({ path })));
  },
  delete: (_workspaceId: string, paths: string[]) => {
    calls.deleted.push(paths);
    return ok({ cancelled: false, items: paths.map((path) => ({ path })) });
  },
  readClipboardFiles: () => ok(systemClipboard),
  writeClipboardFiles: (paths: string[]) => {
    systemClipboard = paths;
  },
};

vi.stubGlobal('window', {
  vterm: { explorer: explorerBridge, system: { writeClipboard: () => undefined } },
  vtermFiles: {},
});

let operations: typeof Operations;
let store: typeof ExplorerStore;
let ui: typeof UiStore;

beforeAll(async () => {
  // Imported after the bridge stub: the renderer's ipc module reads `window.vterm` on load.
  operations = await import('../../../src/renderer/features/explorer/operations');
  store = await import('../../../src/renderer/features/explorer/store');
  ui = await import('../../../src/renderer/store/ui');
  const { useSettings } = await import('../../../src/renderer/store/settings');
  useSettings.setState({ translator: createTranslator('en') });
});

const LOCAL = 'local-ws';
const REMOTE = 'ssh-ws';

beforeEach(() => {
  calls.transfers.length = 0;
  calls.restoreReplaced.length = 0;
  calls.deleted.length = 0;
  systemClipboard = [];
  store.setClipboard(null);
  ui.useUi.setState({ toasts: [] });
  operations.pruneUndo(new Set()); // every test starts with empty undo histories
  store.useExplorer.setState({ trees: {} });
  store.ensureTree(LOCAL, '/Users/me/project', LOCAL_CAPABILITIES);
  store.ensureTree(REMOTE, '/srv/app', REMOTE_CAPABILITIES);
});

const toasts = (): { text: string | undefined; action: string | undefined }[] =>
  ui.useUi.getState().toasts.map((toast) => ({ text: toast.text, action: toast.action?.key }));

/** Main's answer: every source done at `targetDir/<name>`, with `extra` per item. */
function doneAt(extra: Partial<TransferItemResult> = {}): (r: TransferRequest) => TransferResult {
  return (request) => ({
    cancelled: false,
    items: request.sources.map((source) => ({
      source,
      target: `${request.targetDir}/${source.slice(source.lastIndexOf('/') + 1)}`,
      status: 'done',
      ...extra,
    })),
  });
}

describe('uploads never move (A4)', () => {
  it('a ⌘-drop from Finder onto a remote tree asks for a plain upload and says "Uploaded"', async () => {
    nextTransfer = doneAt();
    await operations.transfer(REMOTE, 'import', ['/Users/me/Desktop/a.txt'], '/srv/app', {
      move: true,
    });
    expect(calls.transfers).toHaveLength(1);
    expect(calls.transfers[0]).toMatchObject({
      kind: 'import',
      sources: ['/Users/me/Desktop/a.txt'],
    });
    expect(calls.transfers[0]).not.toHaveProperty('move');
    expect(toasts()).toEqual([{ text: 'Uploaded “a.txt”.', action: 'explorer.actions.undo' }]);
  });

  it('a ⌘-drop from Finder onto a local tree still moves', async () => {
    nextTransfer = doneAt();
    await operations.transfer(LOCAL, 'import', ['/Users/me/Desktop/a.txt'], '/Users/me/project', {
      move: true,
    });
    expect(calls.transfers[0]).toMatchObject({ kind: 'import', move: true });
    expect(toasts()).toEqual([{ text: 'Moved “a.txt”.', action: undefined }]);
  });

  it('pasting files cut in a local tree into a remote tree uploads copies; the cut stays', async () => {
    const cut = ['/Users/me/project/a.txt', '/Users/me/project/b.txt'];
    operations.copyToClipboard(LOCAL, cut, 'cut');
    expect(systemClipboard).toEqual(cut); // Finder-compatible file list, as on a real ⌘X
    nextTransfer = doneAt();
    await operations.paste(REMOTE, '/srv/app');
    expect(calls.transfers).toHaveLength(1);
    expect(calls.transfers[0]).toMatchObject({
      kind: 'import',
      sources: cut,
      targetDir: '/srv/app',
    });
    expect(calls.transfers[0]).not.toHaveProperty('move');
    expect(toasts().map((toast) => toast.text)).toEqual(['Uploaded 2 items.']);
    // Nothing left the local tree, so the cut is still there to be pasted locally.
    expect(store.useExplorer.getState().clipboard).toEqual({
      mode: 'cut',
      workspaceId: LOCAL,
      paths: cut,
    });
  });
});

describe('Undo after a Replace (A7)', () => {
  it('a remote Replace (deleted for good) offers no Undo and leaves no history', async () => {
    nextTransfer = doneAt({ replaced: true });
    await operations.transfer(REMOTE, 'import', ['/Users/me/Desktop/a.txt'], '/srv/app');
    expect(toasts()).toEqual([{ text: 'Uploaded “a.txt”.', action: undefined }]);
    operations.undoLast(REMOTE);
    expect(toasts().at(-1)).toEqual({ text: 'Nothing to undo.', action: undefined });
    expect(calls.restoreReplaced).toEqual([]);
    expect(calls.deleted).toEqual([]);
  });

  it('a remote copy with Replace inside the tree offers no Undo either', async () => {
    nextTransfer = doneAt({ replaced: true });
    await operations.transfer(REMOTE, 'copy', ['/srv/app/src/a.txt'], '/srv/app');
    expect(toasts()).toEqual([{ text: 'Copied “a.txt”.', action: undefined }]);
    operations.undoLast(REMOTE);
    expect(toasts().at(-1)?.text).toBe('Nothing to undo.');
    expect(calls.restoreReplaced).toEqual([]);
    expect(calls.deleted).toEqual([]);
  });

  it('a local Replace (old item in the Trash) offers Undo, which puts the old item back', async () => {
    nextTransfer = doneAt({ replaced: true, restorable: true });
    await operations.transfer(LOCAL, 'copy', ['/Users/me/project/src/a.txt'], '/Users/me/project');
    expect(toasts()).toEqual([{ text: 'Copied “a.txt”.', action: 'explorer.actions.undo' }]);
    operations.undoLast(LOCAL);
    await vi.waitFor(() => {
      expect(toasts().at(-1)?.text).toBe('Undone.');
    });
    expect(calls.restoreReplaced).toEqual([
      { workspaceId: LOCAL, paths: ['/Users/me/project/a.txt'] },
    ]);
    // The replacement is not deleted separately: putting the old item back trashes it.
    expect(calls.deleted).toEqual([]);
  });

  it('the remote history stays empty even next to local operations that can be undone', async () => {
    nextTransfer = doneAt({ replaced: true, restorable: true });
    await operations.transfer(LOCAL, 'copy', ['/Users/me/project/src/b.txt'], '/Users/me/project');
    nextTransfer = doneAt({ replaced: true });
    await operations.transfer(REMOTE, 'import', ['/Users/me/Desktop/b.txt'], '/srv/app');
    operations.undoLast(REMOTE);
    expect(toasts().at(-1)?.text).toBe('Nothing to undo.');
    expect(calls.restoreReplaced).toEqual([]);
  });
});
