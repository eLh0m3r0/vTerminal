/**
 * Explorer state (renderer). Per workspace: loaded directory listings, expanded folders, root
 * status, git decorations and the view state (selection, cursor, inline edit, filter) — so a
 * selection made in one workspace can never be acted on from another. Shared: the clipboard
 * (it names its workspace), running jobs and drag feedback. Listings are only kept for the root
 * and folders the user opened.
 */
import { create } from 'zustand';
import { buildDecorations, type GitDecorations } from '@shared/explorer/git';
import { EMPTY_EXPLORER_STATE, MAX_EXPANDED, type ExplorerState } from '@shared/explorer/state';
import { startOfDay } from '@shared/explorer/dates';
import { diffListing, type ListingState } from '@shared/explorer/tree';
import type { DirListing, GitSnapshot, RootStatus, TransferProgress } from '@shared/explorer/types';
import type { HostCapabilities } from '@shared/host/types';
import { isSameOrInside } from '@shared/explorer/paths';

export type RootState = RootStatus | { readonly kind: 'error'; readonly message: string };

export interface WorkspaceTree {
  readonly root: string;
  readonly listings: ReadonlyMap<string, ListingState>;
  readonly expanded: ReadonlySet<string>;
  readonly status: RootState;
  /** What the workspace's host supports (unsupported actions are hidden). */
  readonly capabilities: HostCapabilities;
}

export type Editing =
  | { readonly kind: 'rename'; readonly path: string }
  | { readonly kind: 'new'; readonly parent: string; readonly type: 'file' | 'directory' };

export interface Clipboard {
  readonly mode: 'cut' | 'copy';
  readonly workspaceId: string;
  readonly paths: readonly string[];
}

export interface DropHint {
  /** Folder that receives the drop (the root for drops between rows / on blank space). */
  readonly target: string;
  readonly operation: 'move' | 'copy';
  readonly external: boolean;
  /** An external drop into a tree without local paths: an upload (always a copy). */
  readonly upload: boolean;
  /** null when valid; otherwise why the drop is refused or pointless. */
  readonly problem: 'intoItself' | 'sameFolder' | null;
  readonly count: number;
  readonly firstName: string;
}

export interface GitState {
  readonly snapshot: GitSnapshot;
  readonly decorations: GitDecorations;
}

/** What the user is pointing at in one workspace's tree. */
export interface TreeView {
  readonly selection: readonly string[];
  readonly anchor: string | null;
  readonly cursor: string | null;
  readonly editing: Editing | null;
  readonly filter: string;
}

export const EMPTY_VIEW: TreeView = {
  selection: [],
  anchor: null,
  cursor: null,
  editing: null,
  filter: '',
};

interface ExplorerStoreState {
  readonly trees: Readonly<Record<string, WorkspaceTree>>;
  readonly git: Readonly<Record<string, GitState>>;
  /** Persisted expansion of every workspace (also those not opened this session). */
  readonly persisted: ExplorerState;
  /** View state per workspace (absent = EMPTY_VIEW). */
  readonly views: Readonly<Record<string, TreeView>>;
  readonly clipboard: Clipboard | null;
  readonly jobs: Readonly<Record<string, TransferProgress>>;
  readonly drop: DropHint | null;
  /** Paths being dragged from the explorer (shown dimmed). */
  readonly dragging: readonly string[];
  /** Working directory of the active terminal (highlighted). */
  readonly cwd: string | null;
  /** Incremented to ask the tree to scroll a path into view. */
  readonly reveal: { readonly path: string; readonly seq: number } | null;
  /** Local midnight the date groups are relative to (`today.ts` moves it on). */
  readonly today: number;
}

export const useExplorer = create<ExplorerStoreState>(() => ({
  trees: {},
  git: {},
  persisted: EMPTY_EXPLORER_STATE,
  views: {},
  clipboard: null,
  jobs: {},
  drop: null,
  dragging: [],
  cwd: null,
  reveal: null,
  today: startOfDay(Date.now()),
}));

const get = useExplorer.getState;
const set = useExplorer.setState;

export function treeOf(workspaceId: string): WorkspaceTree | undefined {
  return get().trees[workspaceId];
}

/** Creates the tree of a workspace (expansion restored from state.json). */
export function ensureTree(
  workspaceId: string,
  root: string,
  capabilities: HostCapabilities,
): WorkspaceTree {
  const existing = treeOf(workspaceId);
  if (existing?.root === root) return existing;
  const saved = get().persisted.workspaces[workspaceId]?.expanded ?? [];
  const tree: WorkspaceTree = {
    root,
    listings: new Map(),
    expanded: new Set(saved.filter((path) => isSameOrInside(path, root))),
    status: { kind: 'ok' },
    capabilities,
  };
  set((state) => ({ trees: { ...state.trees, [workspaceId]: tree } }));
  return tree;
}

export function updateTree(
  workspaceId: string,
  update: (tree: WorkspaceTree) => WorkspaceTree,
): void {
  set((state) => {
    const tree = state.trees[workspaceId];
    if (!tree) return state;
    const next = update(tree);
    return next === tree ? state : { trees: { ...state.trees, [workspaceId]: next } };
  });
}

export function setListing(workspaceId: string, path: string, listing: ListingState): void {
  updateTree(workspaceId, (tree) => {
    const listings = new Map(tree.listings);
    listings.set(path, listing);
    return { ...tree, listings };
  });
}

/** Stores a fresh listing, keeping unchanged entry objects; returns removed paths. */
export function applyListing(workspaceId: string, listing: DirListing): readonly string[] {
  const previous = treeOf(workspaceId)?.listings.get(listing.path);
  const diff = diffListing(previous?.entries, listing.entries);
  if (
    !diff.changed &&
    previous &&
    !previous.loading &&
    previous.error === undefined &&
    previous.device === listing.device &&
    previous.dates === listing.dates
  )
    return [];
  setListing(workspaceId, listing.path, {
    entries: diff.entries,
    loading: false,
    dates: listing.dates,
    ...(listing.device !== undefined ? { device: listing.device } : {}),
  });
  return diff.removed;
}

export function forgetListings(workspaceId: string, predicate: (path: string) => boolean): void {
  updateTree(workspaceId, (tree) => {
    const keep = [...tree.listings].filter(([path]) => !predicate(path));
    return keep.length === tree.listings.size ? tree : { ...tree, listings: new Map(keep) };
  });
}

export function setExpanded(workspaceId: string, expanded: ReadonlySet<string>): void {
  updateTree(workspaceId, (tree) => ({ ...tree, expanded }));
  const capped = [...expanded].slice(0, MAX_EXPANDED);
  set((state) => ({
    persisted: {
      workspaces: { ...state.persisted.workspaces, [workspaceId]: { expanded: capped } },
    },
  }));
}

export function setRootStatus(workspaceId: string, status: RootState): void {
  updateTree(workspaceId, (tree) =>
    tree.status.kind === status.kind && status.kind === 'ok' ? tree : { ...tree, status },
  );
}

export function setGit(workspaceId: string, snapshot: GitSnapshot): void {
  const root = treeOf(workspaceId)?.root;
  set((state) => ({
    git: {
      ...state.git,
      [workspaceId]: { snapshot, decorations: buildDecorations(snapshot, root ?? '/') },
    },
  }));
}

// --- view state (per workspace) ---

export function viewOf(workspaceId: string): TreeView {
  return get().views[workspaceId] ?? EMPTY_VIEW;
}

/** Hook: part of a workspace's view state. */
export function useView<T>(workspaceId: string, pick: (view: TreeView) => T): T {
  return useExplorer((state) => pick(state.views[workspaceId] ?? EMPTY_VIEW));
}

function updateView(workspaceId: string, patch: Partial<TreeView>): void {
  set((state) => ({
    views: {
      ...state.views,
      [workspaceId]: { ...(state.views[workspaceId] ?? EMPTY_VIEW), ...patch },
    },
  }));
}

export function select(
  workspaceId: string,
  paths: readonly string[],
  cursor: string | null,
  anchor = cursor,
): void {
  updateView(workspaceId, { selection: paths, cursor, anchor });
}

export function clearSelection(workspaceId: string): void {
  updateView(workspaceId, { selection: [], cursor: null, anchor: null });
}

export function setEditing(workspaceId: string, editing: Editing | null): void {
  updateView(workspaceId, { editing });
}

export function setFilter(workspaceId: string, filter: string): void {
  updateView(workspaceId, { filter });
}

/** Forgets the view state of workspaces that are gone. */
export function pruneViews(workspaceIds: ReadonlySet<string>): void {
  const views = get().views;
  if (Object.keys(views).every((id) => workspaceIds.has(id))) return;
  set({ views: Object.fromEntries(Object.entries(views).filter(([id]) => workspaceIds.has(id))) });
}

export function setClipboard(clipboard: Clipboard | null): void {
  set({ clipboard });
}

export function setDrop(drop: DropHint | null): void {
  const current = get().drop;
  if (
    current === drop ||
    (current &&
      drop &&
      current.target === drop.target &&
      current.operation === drop.operation &&
      current.upload === drop.upload &&
      current.problem === drop.problem &&
      current.count === drop.count)
  )
    return;
  set({ drop });
}

export function setDragging(paths: readonly string[]): void {
  if (paths.length === 0 && get().dragging.length === 0) return;
  set({ dragging: paths });
}

export function setCwd(cwd: string | null): void {
  if (get().cwd !== cwd) set({ cwd });
}

export function requestReveal(path: string): void {
  set((state) => ({ reveal: { path, seq: (state.reveal?.seq ?? 0) + 1 } }));
}

/** Jobs that already finished: late progress events must not bring their panel back. */
const finishedJobs = new Set<string>();

export function setJob(progress: TransferProgress | null, jobId?: string): void {
  if (progress && finishedJobs.has(progress.jobId)) return;
  if (!progress && jobId) finishedJobs.add(jobId);
  set((state) => {
    if (progress) return { jobs: { ...state.jobs, [progress.jobId]: progress } };
    return {
      jobs: Object.fromEntries(Object.entries(state.jobs).filter(([id]) => id !== jobId)),
    };
  });
}

export function setPersisted(persisted: ExplorerState): void {
  set({ persisted });
}
