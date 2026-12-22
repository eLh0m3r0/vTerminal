/**
 * Explorer actions with their user feedback: create, rename, move/copy/duplicate/import (with
 * progress, per-item error reports and an Undo toast), Trash/delete, clipboard (internal cut and
 * Finder-compatible copy/paste), opening, revealing and "open terminal here".
 */
import {
  basename,
  dirname,
  isSameOrInside,
  join,
  outermost,
  relativeTo,
} from '@shared/explorer/paths';
import type { MessageKey } from '@shared/i18n';
import type { TransferItemResult, TransferKind, TransferResult } from '@shared/explorer/types';
import { bridge, call, IpcCallError } from '../../ipc';
import { t } from '../../i18n';
import { pushToast, requestItemFocus } from '../../store/ui';
import {
  activeWorkspace,
  addTab,
  createTab,
  flushState,
  newId,
  replaceItemProps,
} from '../../store/workspace';
import { notifyFileEvent } from '../../workbench/fileEvents';
import { openFile } from '../../workbench/open';
import { logWarning } from '../../workbench/report';
import { loadDir, refreshAll, reveal } from './model';
import { withFileAccess } from './terminalFolder';
import {
  select,
  setClipboard,
  setEditing,
  setExpanded,
  setJob,
  treeOf,
  useExplorer,
} from './store';
import { rebasePaths } from '@shared/explorer/tree';
import { errorDetail, userMessage } from '../../workbench/errors';
import { errorMessageKey } from '@shared/errors';

export { showSortMenu, showViewMenu } from './headerMenus';

// ------------------------------------------------------------------------------------------
// Feedback
// ------------------------------------------------------------------------------------------
const CODE_KEYS: Readonly<Record<string, MessageKey>> = {
  'not-found': 'explorer.errors.codes.not-found',
  exists: 'explorer.errors.codes.exists',
  'permission-denied': 'explorer.errors.codes.permission-denied',
  'not-a-directory': 'explorer.errors.codes.not-a-directory',
  'is-a-directory': 'explorer.errors.codes.is-a-directory',
  'invalid-argument': 'explorer.errors.codes.invalid-argument',
  aborted: 'explorer.errors.codes.aborted',
  unavailable: 'explorer.errors.codes.unavailable',
  'too-large': 'explorer.errors.codes.too-large',
  timeout: 'explorer.errors.codes.timeout',
  io: 'explorer.errors.codes.io',
  intoItself: 'explorer.errors.codes.intoItself',
  containsSource: 'explorer.errors.codes.containsSource',
};

/**
 * Plain-language reason for an error code: the explorer's own wording, else the app-wide one
 * (@shared/errors) — never the raw message, which only goes into the toast's detail line.
 */
export function reason(code: string | undefined): string {
  const key = code !== undefined ? CODE_KEYS[code] : undefined;
  return t(key ?? errorMessageKey(code));
}

function describeError(error: unknown): string {
  return error instanceof IpcCallError ? reason(error.code) : userMessage(error);
}

function fail(action: MessageKey, error: unknown): void {
  pushToast({
    level: 'error',
    text: t('explorer.errors.operation', { action: t(action), message: describeError(error) }),
    detail: errorDetail(error),
  });
  logWarning(`explorer: ${action} failed`, error);
}

function info(text: string, undo?: () => void): void {
  pushToast({
    level: 'info',
    text,
    ...(undo ? { action: { key: 'explorer.actions.undo', run: undo } } : {}),
  });
}

function reportFailures(items: readonly TransferItemResult[]): void {
  const failed = items.filter((item) => item.status === 'failed');
  const first = failed[0];
  if (!first) return;
  const message = reason(first.error?.code);
  pushToast({
    level: 'error',
    ...(first.error?.message ? { detail: first.error.message } : {}),
    text:
      failed.length === 1
        ? t('explorer.errors.failedOne', { name: basename(first.source), message })
        : t('explorer.errors.failed', {
            count: failed.length,
            name: basename(first.source),
            message,
          }),
  });
}

/** A rename or move of one entry (a folder move covers everything inside). */
interface FileMove {
  readonly from: string;
  readonly to: string;
}

// ------------------------------------------------------------------------------------------
// Undo — one history per workspace: ⌘Z only ever undoes what was done in the visible one
// ------------------------------------------------------------------------------------------
type UndoEntry =
  | {
      readonly kind: 'moves';
      readonly workspaceId: string;
      readonly moves: readonly FileMove[];
      /** Destinations whose previous item was replaced (it is in the Trash). */
      readonly replaced: readonly string[];
    }
  | {
      readonly kind: 'created';
      readonly workspaceId: string;
      readonly paths: readonly string[];
      readonly replaced: readonly string[];
    }
  | { readonly kind: 'trashed'; readonly workspaceId: string; readonly paths: readonly string[] };

const undoStacks = new Map<string, UndoEntry[]>();
const MAX_UNDO = 20;

function remember(entry: UndoEntry): () => void {
  const stack = undoStacks.get(entry.workspaceId) ?? [];
  undoStacks.set(entry.workspaceId, stack);
  stack.push(entry);
  if (stack.length > MAX_UNDO) stack.shift();
  return () => {
    const current = undoStacks.get(entry.workspaceId);
    const index = current ? current.lastIndexOf(entry) : -1;
    if (!current || index < 0) return;
    current.splice(index, 1);
    void revert(entry);
  };
}

/** Forgets the histories of workspaces that are gone. */
export function pruneUndo(workspaceIds: ReadonlySet<string>): void {
  for (const id of [...undoStacks.keys()]) if (!workspaceIds.has(id)) undoStacks.delete(id);
}

/** Undo of a Replace: the replacement goes to the Trash, the replaced item comes back. */
async function putBackReplaced(workspaceId: string, paths: readonly string[]): Promise<void> {
  const items = await call(bridge.explorer.restoreReplaced(workspaceId, [...paths]));
  for (const item of items)
    if (!item.error) notifyFileEvent({ kind: 'created', workspaceId, path: item.path });
  const failed = items.find((item) => item.error);
  if (failed?.error) throw new IpcCallError(failed.error.code, failed.error.message);
}

async function revert(entry: UndoEntry): Promise<void> {
  try {
    if (entry.kind === 'created') {
      const plain = entry.paths.filter((path) => !entry.replaced.includes(path));
      if (plain.length > 0) {
        const result = await call(bridge.explorer.delete(entry.workspaceId, plain));
        for (const item of result.items)
          if (!item.error)
            notifyFileEvent({ kind: 'deleted', workspaceId: entry.workspaceId, path: item.path });
        const failed = result.items.find((item) => item.error);
        if (failed?.error) throw new IpcCallError(failed.error.code, failed.error.message);
      }
      if (entry.replaced.length > 0) await putBackReplaced(entry.workspaceId, entry.replaced);
    } else if (entry.kind === 'trashed') {
      const items = await call(bridge.explorer.restore(entry.workspaceId, [...entry.paths]));
      for (const item of items)
        if (!item.error)
          notifyFileEvent({ kind: 'created', workspaceId: entry.workspaceId, path: item.path });
      const failed = items.find((item) => item.error);
      if (failed?.error) throw new IpcCallError(failed.error.code, failed.error.message);
    } else {
      const back: FileMove[] = [];
      try {
        // Undo in reverse order; each item goes back to its folder, then gets its old name back.
        for (const move of [...entry.moves].reverse()) {
          let current = move.to;
          try {
            if (dirname(move.to) !== dirname(move.from)) {
              const result = await runQuietTransfer(
                entry.workspaceId,
                'move',
                [current],
                dirname(move.from),
              );
              const item = result.items[0];
              if (item?.status !== 'done' || !item.target)
                throw new IpcCallError(item?.error?.code ?? 'io', item?.error?.message ?? '');
              current = item.target;
            }
            if (basename(current) !== basename(move.from))
              current = await call(
                bridge.explorer.rename(entry.workspaceId, current, basename(move.from)),
              );
          } finally {
            if (current !== move.to) back.push({ from: move.to, to: current });
          }
        }
      } finally {
        // What did go back is followed by the tree and open editors even when a later item
        // failed: an editor must never keep pointing at a path its file has left.
        followMoves(entry.workspaceId, back);
      }
      if (entry.replaced.length > 0) await putBackReplaced(entry.workspaceId, entry.replaced);
    }
    info(t('explorer.done.undone'));
  } catch (error) {
    pushToast({
      level: 'error',
      text: t('explorer.errors.undo', { message: describeError(error) }),
    });
  } finally {
    // Partly undone is still changed: the tree shows what is there now.
    refreshAll(entry.workspaceId);
  }
}

/** ⌘Z in the explorer: undoes the last operation of that workspace. */
export function undoLast(workspaceId: string): void {
  const entry = undoStacks.get(workspaceId)?.pop();
  if (!entry) {
    info(t('explorer.done.nothingToUndo'));
    return;
  }
  void revert(entry);
}

// ------------------------------------------------------------------------------------------
// Moves keep the tree state and open items in step
// ------------------------------------------------------------------------------------------
function followMoves(workspaceId: string, moves: readonly FileMove[]): void {
  const tree = treeOf(workspaceId);
  if (tree) {
    let expanded = [...tree.expanded];
    for (const move of moves) expanded = rebasePaths(expanded, move.from, move.to);
    setExpanded(workspaceId, new Set(expanded));
    // Folders that stay open under their new path need their listings there.
    for (const path of expanded) if (!tree.expanded.has(path)) void loadDir(workspaceId, path);
  }
  // Open editors, previews and diffs (and their unsaved buffers) follow through the workbench.
  for (const move of moves) notifyFileEvent({ kind: 'moved', workspaceId, ...move });
}

// ------------------------------------------------------------------------------------------
// Transfers
// ------------------------------------------------------------------------------------------
function runQuietTransfer(
  workspaceId: string,
  kind: TransferKind,
  sources: readonly string[],
  targetDir: string,
  move?: boolean,
): Promise<TransferResult> {
  const jobId = newId();
  return call(
    bridge.explorer.transfer({
      jobId,
      workspaceId,
      kind,
      sources: [...sources],
      targetDir,
      ...(move !== undefined ? { move } : {}),
    }),
  ).finally(() => {
    setJob(null, jobId);
  });
}

export async function transfer(
  workspaceId: string,
  kind: TransferKind,
  sources: readonly string[],
  targetDir: string,
  options: { readonly move?: boolean } = {},
): Promise<void> {
  if (sources.length === 0) return;
  const uploaded = kind === 'import' && treeOf(workspaceId)?.capabilities.localPaths === false;
  // An upload never moves (`externalDropOperation`): main is not asked to, nor is it reported.
  const move = kind === 'import' && !uploaded ? options.move : undefined;
  let result: TransferResult;
  try {
    result = await runQuietTransfer(workspaceId, kind, outermost(sources), targetDir, move);
  } catch (error) {
    fail('explorer.actions.paste', error);
    return;
  }
  const done = result.items.filter((item) => item.status === 'done' && item.target !== null);
  const parents = new Set([targetDir, ...sources.map(dirname)]);
  for (const parent of parents) void loadDir(workspaceId, parent);
  reportFailures(result.items);
  if (result.cancelled) info(t('explorer.done.cancelled'));
  if (done.length === 0) return;
  const targets = done.map((item) => item.target as string);
  const moved = kind === 'move' || move === true;
  const replaced = done.filter((item) => item.replaced).map((item) => item.target as string);
  // A replaced item that was deleted for good (no Trash) cannot come back: no Undo then.
  const undoable = done.every((item) => !item.replaced || item.restorable === true);
  let undo: (() => void) | undefined;
  if (moved && kind === 'move') {
    const moves = done.map((item) => ({ from: item.source, to: item.target as string }));
    followMoves(workspaceId, moves);
    if (undoable) undo = remember({ kind: 'moves', workspaceId, moves, replaced });
  } else if (!moved && undoable) {
    undo = remember({ kind: 'created', workspaceId, paths: targets, replaced });
  }
  // A replaced file that is open now shows the new content (or is re-checked on SSH).
  for (const path of replaced) notifyFileEvent({ kind: 'created', workspaceId, path });
  select(workspaceId, targets, targets[0] ?? null);
  if (targets[0]) void reveal(workspaceId, targets[0]);
  const first = basename(targets[0] ?? '');
  info(
    moved
      ? done.length === 1
        ? t('explorer.done.movedOne', { name: first })
        : t('explorer.done.moved', { count: done.length })
      : uploaded
        ? done.length === 1
          ? t('explorer.done.uploadedOne', { name: first })
          : t('explorer.done.uploaded', { count: done.length })
        : done.length === 1
          ? t('explorer.done.copiedOne', { name: first })
          : t('explorer.done.copied', { count: done.length }),
    undo,
  );
}

/**
 * "Download…" (hosts without local paths): copies the selection into a local folder the user
 * picks, with the same conflict questions, progress and cancel as any copy.
 */
export async function download(workspaceId: string, paths: readonly string[]): Promise<void> {
  if (paths.length === 0) return;
  let folder: string | null;
  try {
    folder = await call(bridge.explorer.pickDownloadFolder());
  } catch (error) {
    fail('explorer.actions.download', error);
    return;
  }
  if (folder === null) return;
  let result: TransferResult;
  try {
    result = await runQuietTransfer(workspaceId, 'export', outermost(paths), folder);
  } catch (error) {
    fail('explorer.actions.download', error);
    return;
  }
  reportFailures(result.items);
  if (result.cancelled) info(t('explorer.done.cancelled'));
  const done = result.items.filter((item) => item.status === 'done' && item.target !== null);
  if (done.length === 0) return;
  const name = basename(done[0]?.target ?? '');
  info(
    done.length === 1
      ? t('explorer.done.downloadedOne', { name, folder: basename(folder) || folder })
      : t('explorer.done.downloaded', { count: done.length, folder: basename(folder) || folder }),
  );
}

export function cancelJob(jobId: string): void {
  bridge.explorer.cancel(jobId);
}

// ------------------------------------------------------------------------------------------
// Create / rename / delete
// ------------------------------------------------------------------------------------------
export async function create(
  workspaceId: string,
  parent: string,
  name: string,
  type: 'file' | 'directory',
): Promise<boolean> {
  const path = join(parent, name);
  try {
    await call(bridge.explorer.create(workspaceId, path, type));
  } catch (error) {
    fail('explorer.actions.create', error);
    return false;
  }
  setEditing(workspaceId, null);
  await loadDir(workspaceId, parent);
  select(workspaceId, [path], path);
  await reveal(workspaceId, path);
  const undo = remember({ kind: 'created', workspaceId, paths: [path], replaced: [] });
  info(t('explorer.done.created', { name }), undo);
  if (type === 'file') openPinned(path);
  return true;
}

export async function rename(workspaceId: string, path: string, name: string): Promise<boolean> {
  if (name === basename(path)) {
    setEditing(workspaceId, null);
    return true;
  }
  let target: string;
  try {
    target = await call(bridge.explorer.rename(workspaceId, path, name));
  } catch (error) {
    fail('explorer.actions.rename', error);
    return false;
  }
  setEditing(workspaceId, null);
  const moves = [{ from: path, to: target }];
  followMoves(workspaceId, moves);
  await loadDir(workspaceId, dirname(path));
  select(workspaceId, [target], target);
  requestFocus();
  const undo = remember({ kind: 'moves', workspaceId, moves, replaced: [] });
  info(t('explorer.done.renamed', { name }), undo);
  return true;
}

export async function deletePaths(workspaceId: string, paths: readonly string[]): Promise<void> {
  const targets = outermost(paths);
  if (targets.length === 0) return;
  let result;
  try {
    result = await call(bridge.explorer.delete(workspaceId, targets));
  } catch (error) {
    fail('explorer.actions.trash', error);
    return;
  }
  if (result.cancelled) return;
  for (const parent of new Set(targets.map(dirname))) void loadDir(workspaceId, parent);
  const ok = result.items.filter((item) => !item.error);
  const failed = result.items.filter((item) => item.error);
  if (failed[0]?.error) {
    reportFailures(
      failed.map((item) => ({
        source: item.path,
        target: null,
        status: 'failed',
        ...(item.error ? { error: item.error } : {}),
      })),
    );
  }
  // Open editors of deleted files show the deleted state right away.
  for (const item of ok) notifyFileEvent({ kind: 'deleted', workspaceId, path: item.path });
  if (ok.length === 0) return;
  const permanent = treeOf(workspaceId)?.capabilities.trash === false;
  const first = basename(ok[0]?.path ?? '');
  // Undo puts back what the Trash reported a place for (all of it with the native trash).
  const restorable = ok.filter((item) => item.restorable).map((item) => item.path);
  const undo =
    restorable.length > 0
      ? remember({ kind: 'trashed', workspaceId, paths: restorable })
      : undefined;
  info(
    permanent
      ? ok.length === 1
        ? t('explorer.done.deletedOne', { name: first })
        : t('explorer.done.deleted', { count: ok.length })
      : ok.length === 1
        ? t('explorer.done.trashedOne', { name: first })
        : t('explorer.done.trashed', { count: ok.length }),
    undo,
  );
}

// ------------------------------------------------------------------------------------------
// Clipboard
// ------------------------------------------------------------------------------------------
export function copyToClipboard(
  workspaceId: string,
  paths: readonly string[],
  mode: 'cut' | 'copy',
): void {
  if (paths.length === 0) return;
  setClipboard({ mode, workspaceId, paths: outermost(paths) });
  // Remote paths mean nothing to Finder: the system clipboard gets them as text only (which
  // also tells a later paste that nothing was copied in Finder since).
  if (treeOf(workspaceId)?.capabilities.localPaths === false)
    bridge.system.writeClipboard(outermost(paths).join('\n'));
  else bridge.explorer.writeClipboardFiles(outermost(paths));
}

export async function paste(workspaceId: string, targetDir: string): Promise<void> {
  let system: string[];
  try {
    system = await call(bridge.explorer.readClipboardFiles());
  } catch (error) {
    fail('explorer.actions.paste', error);
    return;
  }
  const internal = useExplorer.getState().clipboard;
  const remote = treeOf(workspaceId)?.capabilities.localPaths === false;
  // Ours while the system clipboard still holds what we put there: the same files (local
  // trees), or no files at all (remote trees put text there). Files copied in Finder since then
  // are pasted instead — an upload for remote trees.
  const ours =
    internal !== null &&
    internal.workspaceId === workspaceId &&
    (remote
      ? system.length === 0
      : system.length === internal.paths.length &&
        system.every((path, index) => path === internal.paths[index]));
  if (ours) {
    if (internal.mode === 'cut') setClipboard(null);
    // Pasting onto a copied folder itself puts the copy next to it (never into itself).
    const own = internal.paths.find((path) => isSameOrInside(targetDir, path));
    await transfer(
      workspaceId,
      internal.mode === 'cut' ? 'move' : 'copy',
      internal.paths,
      own !== undefined ? dirname(own) : targetDir,
    );
    return;
  }
  if (system.length === 0) {
    pushToast({ level: 'info', key: 'explorer.errors.nothingToPaste' });
    return;
  }
  await transfer(workspaceId, 'import', system, targetDir);
}

export function copyPaths(workspaceId: string, paths: readonly string[], relative: boolean): void {
  const tree = treeOf(workspaceId);
  if (!tree || paths.length === 0) return;
  const text = paths
    .map((path) => (relative ? (relativeTo(path, tree.root) ?? path) || '.' : path))
    .join('\n');
  bridge.system.writeClipboard(text);
  info(
    paths.length === 1
      ? t('explorer.done.pathCopied')
      : t('explorer.done.pathsCopied', { count: paths.length }),
  );
}

// ------------------------------------------------------------------------------------------
// Opening
// ------------------------------------------------------------------------------------------
/**
 * Runs `open` for files of the active explorer; a terminal-only workspace's files are granted
 * first (they open in a workspace with a folder, see ./terminalFolder).
 */
export function openingFiles(paths: readonly string[], open: () => void): void {
  const workspace = activeWorkspace();
  if (!workspace) return;
  withFileAccess(workspace.id, paths, open, (error) => {
    fail('explorer.actions.open', error);
  });
}

/** Opens a file pinned (a preview item showing it is turned into a normal one). */
export function openPinned(path: string, toSide = false): void {
  openingFiles([path], () => {
    const id = openFile({ path, preview: false, toSide });
    if (id === null) return;
    requestItemFocus(id);
    replaceItemProps(id, (item) =>
      item.type === 'editor' && item.props.preview
        ? { ...item, props: { ...item.props, preview: false } }
        : item,
    );
  });
}

export function openPreview(path: string): void {
  openingFiles([path], () => {
    openFile({ path, preview: true });
  });
}

export function openDefault(workspaceId: string, path: string): void {
  call(bridge.explorer.openDefault(workspaceId, path)).catch((error: unknown) => {
    fail('explorer.actions.open', error);
  });
}

export function revealInFinder(path: string): void {
  call(bridge.workspaces.revealInFinder(path)).catch((error: unknown) => {
    fail('explorer.actions.open', error);
  });
}

export function openTerminalHere(workspaceId: string, dir: string): void {
  addTab(workspaceId, createTab(dir));
  flushState();
}

// ------------------------------------------------------------------------------------------
// Focus
// ------------------------------------------------------------------------------------------
let focusTree: (() => void) | null = null;
/**
 * Focus was asked for before the (lazily loaded) tree existed: it takes focus when it mounts —
 * shortly after, not whenever some tree mounts later (a workspace without a tree shows none).
 */
let focusPendingSince: number | null = null;
const PENDING_FOCUS_MS = 2000;

/** The tree registers how to take focus back (after inline edits, from commands). */
export function setFocusHandler(handler: (() => void) | null): void {
  focusTree = handler;
  const pending =
    focusPendingSince !== null && performance.now() - focusPendingSince < PENDING_FOCUS_MS;
  if (handler) focusPendingSince = null;
  if (handler && pending) handler();
}

export function requestFocus(): void {
  if (focusTree) focusTree();
  else focusPendingSince = performance.now();
}
