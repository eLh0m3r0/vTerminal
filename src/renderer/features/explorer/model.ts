/**
 * Loading and refreshing the tree: lazy listings (one request per folder at a time), expand /
 * collapse with persistence, re-reading only loaded folders on file-system events, and revealing
 * a path by opening its ancestors.
 */
import { ancestors, dirname, isInside, isSameOrInside } from '@shared/explorer/paths';
import { datesFor, effectiveSort } from '@shared/explorer/tree';
import type { ListingDates } from '@shared/explorer/types';
import { capabilitiesFor } from '@shared/host/capabilities';
import type { FileWorkspace } from '@shared/state/schema';
import { bridge, call, IpcCallError } from '../../ipc';
import { useSettings } from '../../store/settings';
import { useWorkspaces } from '../../store/workspace';
import {
  applyListing,
  ensureTree,
  forgetListings,
  requestReveal,
  select,
  setExpanded,
  setListing,
  setRootStatus,
  treeOf,
  useExplorer,
  viewOf,
  type WorkspaceTree,
} from './store';
import { userMessage } from '../../workbench/errors';

const inFlight = new Map<string, Promise<void>>();
const again = new Set<string>();

/** The dates a workspace's listings need for the current sort order. */
export function wantedDates(
  tree: Pick<WorkspaceTree, 'capabilities'>,
  sort = useSettings.getState().values['explorer.sort'],
): ListingDates {
  return datesFor(effectiveSort(sort, tree.capabilities));
}

/** (Re)reads one folder. Concurrent requests for the same folder collapse into one more read. */
export function loadDir(workspaceId: string, path: string): Promise<void> {
  const key = `${workspaceId}\0${path}`;
  const running = inFlight.get(key);
  if (running) {
    again.add(key);
    return running;
  }
  const tree = treeOf(workspaceId);
  if (!tree) return Promise.resolve();
  const existing = tree.listings.get(path);
  if (!existing) setListing(workspaceId, path, { loading: true });
  const task = call(bridge.explorer.list(workspaceId, path, wantedDates(tree)))
    .then((listing) => {
      const removed = applyListing(workspaceId, listing);
      if (removed.length > 0) pruneRemoved(workspaceId, removed);
      if (path === treeOf(workspaceId)?.root) setRootStatus(workspaceId, { kind: 'ok' });
    })
    .catch((error: unknown) => {
      const current = treeOf(workspaceId);
      if (!current) return;
      if (path === current.root) {
        setRootStatus(
          workspaceId,
          error instanceof IpcCallError && error.code === 'not-found'
            ? { kind: 'missing' }
            : { kind: 'error', message: userMessage(error) },
        );
        return;
      }
      if (error instanceof IpcCallError && error.code === 'not-found') {
        // The folder vanished: drop it (its parent's listing will no longer show it).
        forgetListings(workspaceId, (candidate) => isSameOrInside(candidate, path));
        return;
      }
      const known = current.listings.get(path);
      setListing(workspaceId, path, {
        ...(known?.entries ? { entries: known.entries } : {}),
        ...(known?.dates ? { dates: known.dates } : {}),
        loading: false,
        error: userMessage(error),
      });
    })
    .finally(() => {
      inFlight.delete(key);
      if (again.delete(key)) void loadDir(workspaceId, path);
    });
  inFlight.set(key, task);
  return task;
}

/** Deleted entries leave the selection; their listings are dropped. */
function pruneRemoved(workspaceId: string, removed: readonly string[]): void {
  const gone = (path: string): boolean => removed.some((r) => isSameOrInside(path, r));
  forgetListings(workspaceId, gone);
  const { selection, cursor } = viewOf(workspaceId);
  if (selection.some(gone) || (cursor !== null && gone(cursor))) {
    const kept = selection.filter((path) => !gone(path));
    select(workspaceId, kept, cursor !== null && gone(cursor) ? (kept[0] ?? null) : cursor);
  }
}

/** Opens a workspace's tree: root listing and every restored expanded folder. */
export async function openTree(
  workspace: Pick<FileWorkspace, 'id' | 'root' | 'kind'>,
): Promise<void> {
  const workspaceId = workspace.id;
  const root = workspace.root;
  const tree = ensureTree(workspaceId, root, capabilitiesFor(workspace.kind));
  await loadDir(workspaceId, root);
  for (const path of tree.expanded) if (isInside(path, root)) void loadDir(workspaceId, path);
}

export function isExpanded(workspaceId: string, path: string): boolean {
  return treeOf(workspaceId)?.expanded.has(path) ?? false;
}

export function expand(workspaceId: string, path: string): void {
  const tree = treeOf(workspaceId);
  if (!tree || tree.expanded.has(path)) return;
  setExpanded(workspaceId, new Set([...tree.expanded, path]));
  void loadDir(workspaceId, path);
}

export function collapse(workspaceId: string, path: string): void {
  const tree = treeOf(workspaceId);
  if (!tree?.expanded.has(path)) return;
  const next = new Set(tree.expanded);
  next.delete(path);
  setExpanded(workspaceId, next);
}

export function toggle(workspaceId: string, path: string): void {
  if (isExpanded(workspaceId, path)) collapse(workspaceId, path);
  else expand(workspaceId, path);
}

export function collapseAll(workspaceId: string): void {
  if (treeOf(workspaceId)) setExpanded(workspaceId, new Set());
}

/** Opens every folder leading to `path` and asks the tree to scroll it into view. */
export async function reveal(workspaceId: string, path: string): Promise<void> {
  const tree = treeOf(workspaceId);
  if (!tree || !isInside(path, tree.root)) return;
  const folders = ancestors(path).filter((folder) => isInside(folder, tree.root));
  const expanded = new Set(tree.expanded);
  for (const folder of folders) expanded.add(folder);
  setExpanded(workspaceId, expanded);
  await Promise.all(
    folders
      .filter((folder) => !treeOf(workspaceId)?.listings.get(folder)?.entries)
      .map((folder) => loadDir(workspaceId, folder)),
  );
  requestReveal(path);
}

/**
 * File-system events: re-read the loaded folders that contain or are the changed paths. Cached
 * listings of collapsed folders are dropped (they are read again when opened).
 */
export function applyChanges(workspaceId: string, paths: readonly string[]): void {
  const tree = treeOf(workspaceId);
  if (!tree) return;
  const all = paths.includes(tree.root);
  const dirs = new Set<string>();
  // A change inside a folder also changes that folder's own date, listed in its parent.
  const byModified = wantedDates(tree) === 'modified';
  for (const path of paths) {
    const parent = dirname(path);
    dirs.add(path);
    dirs.add(parent);
    if (byModified) dirs.add(dirname(parent));
  }
  const visible = (dir: string): boolean => dir === tree.root || tree.expanded.has(dir);
  const stale: string[] = [];
  for (const dir of tree.listings.keys()) {
    if (!all && !dirs.has(dir)) continue;
    if (visible(dir)) void loadDir(workspaceId, dir);
    else stale.push(dir);
  }
  if (stale.length > 0) forgetListings(workspaceId, (dir) => stale.includes(dir));
}

/** Re-reads everything loaded (after own operations on hosts without a watcher, refresh). */
export function refreshAll(workspaceId: string): void {
  const tree = treeOf(workspaceId);
  if (tree) applyChanges(workspaceId, [tree.root]);
}

let saveTimer: number | null = null;

/** Persists expansion state (debounced) whenever it changes. */
export function installPersistence(): void {
  useExplorer.subscribe((state, previous) => {
    if (state.persisted === previous.persisted) return;
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = null;
      // Workspaces that were closed take their expansion state with them.
      const ids = new Set(useWorkspaces.getState().workspaces.map((workspace) => workspace.id));
      const entries = Object.entries(useExplorer.getState().persisted.workspaces);
      bridge.explorer.saveState({
        workspaces: Object.fromEntries(entries.filter(([id]) => ids.has(id))),
      });
    }, 500);
  });
}
