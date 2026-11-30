/**
 * state.json — everything about the window that is not a user preference: workspaces, tabs,
 * layouts, sidebar sizes, window bounds, terminal zoom. Track-specific state (explorer expansion,
 * recent files) gets its own optional top-level key so tracks do not collide.
 */
import { normalizePath } from '../explorer/paths';
import type { PaneItem } from '../items';
import { layoutSchema, normalize, paneIds, validateLayout, type LayoutNode } from '../layout';
import { migrateDocument, type JsonObject, type Migration } from '../persistence/migrate';
import * as v from '../schema';
import { fileKind } from '../documents/files';
import { WORKSPACE_COLORS } from '../themes/types';
import { repairDocument, type StateRepair } from './repair';
import { dropRetiredItems } from './retired';

export { clipText, type StateRepair } from './repair';

export const STATE_VERSION = 2;

/** What a recovered terminal was (see TerminalItemProps.recovered). */
export interface RecoveredSession {
  readonly program: string;
  readonly remote: boolean;
  readonly host?: string;
}

/**
 * What a session of a version-1 "Recovered sessions" workspace was, from what vTerminal still
 * knows about it (its snapshot, the recorded SSH origin); null when nothing is known.
 */
export type ClassifySession = (sessionId: string) => RecoveredSession | null;

/**
 * Unknown: treated as an SSH session of unknown host — it can be shown and closed, never started
 * again (a local shell in its place could pose as the remote one).
 */
const UNKNOWN_SESSION: RecoveredSession = { program: 'terminal', remote: true };

/** Every terminal item below a layout node gets `recovered` (where it has none). */
function markRecovered(node: unknown, classify: ClassifySession): unknown {
  if (typeof node !== 'object' || node === null) return node;
  const record = node as JsonObject;
  if (Array.isArray(record.children)) {
    return { ...record, children: record.children.map((child) => markRecovered(child, classify)) };
  }
  if (!Array.isArray(record.items)) return node;
  const items = record.items.map((item: unknown) => {
    if (typeof item !== 'object' || item === null) return item;
    const { type, props } = item as JsonObject;
    if (type !== 'terminal' || typeof props !== 'object' || props === null) return item;
    const terminal = props as JsonObject;
    if (terminal.recovered !== undefined || typeof terminal.sessionId !== 'string') return item;
    const found = classify(terminal.sessionId) ?? UNKNOWN_SESSION;
    return { ...(item as JsonObject), props: { ...terminal, recovered: { ...found } } };
  });
  return { ...record, items };
}

/**
 * Version 2: the "Recovered sessions" workspace has a kind of its own without a file root
 * (version 1 rooted it at the home folder, which made every file below `~` count as inside a
 * workspace), and its terminals say what they were — version 1 did not, so an SSH session in it
 * could be restarted as a local shell posing as it.
 */
function migrateRecoveredWorkspaces(doc: JsonObject, classify: ClassifySession): JsonObject {
  if (!Array.isArray(doc.workspaces)) return doc;
  const workspaces: unknown[] = doc.workspaces.map((workspace: unknown) => {
    if (typeof workspace !== 'object' || workspace === null) return workspace;
    const { recovered, root: _root, ...rest } = workspace as JsonObject;
    if (recovered !== true) return workspace;
    const tabs = Array.isArray(rest.tabs)
      ? rest.tabs.map((tab: unknown) =>
          typeof tab === 'object' && tab !== null
            ? {
                ...(tab as JsonObject),
                layout: markRecovered((tab as JsonObject).layout, classify),
              }
            : tab,
        )
      : rest.tabs;
    return { ...rest, tabs, kind: 'sessions' };
  });
  return { ...doc, workspaces };
}

function stateMigrationsWith(classify: ClassifySession): Readonly<Record<number, Migration>> {
  return { 1: (doc) => migrateRecoveredWorkspaces(doc, classify) };
}

export const stateMigrations: Readonly<Record<number, Migration>> = stateMigrationsWith(() => null);

export const SIDEBAR_LIMITS = {
  left: { min: 180, max: 480, default: 248 },
  right: { min: 200, max: 640, default: 280 },
} as const;
export const TERMINAL_ZOOM_LIMITS = { min: -6, max: 24 } as const;
/** Upper bounds of state.json; the UI enforces them when it creates things. */
export const STATE_LIMITS = {
  workspaces: 200,
  tabsPerWorkspace: 500,
  workspaceName: 200,
  tabTitle: 200,
} as const;

/**
 * `terminals` is the built-in group of loose terminals (File › New Terminal): like `sessions`
 * it has no folder; there is at most one, listed apart from the project workspaces.
 */
export const WORKSPACE_KINDS = ['local', 'ssh', 'sessions', 'terminals'] as const;
export type WorkspaceKind = (typeof WORKSPACE_KINDS)[number];

const tabSchema = v.object(
  {
    id: v.id(),
    title: v.optional(v.string({ max: STATE_LIMITS.tabTitle })),
    layout: layoutSchema,
    activePaneId: v.id(),
    zoomedPaneId: v.optional(v.id()),
  },
  { unknownKeys: 'strip' },
);

const workspaceSchema = v.object(
  {
    id: v.id(),
    name: v.string({ min: 1, max: STATE_LIMITS.workspaceName }),
    color: v.oneOf(WORKSPACE_COLORS),
    icon: v.optional(v.string({ max: 50 })),
    /**
     * `local` and `ssh` workspaces are bound to a folder (`root`); a `sessions` workspace
     * ("Recovered sessions", made by vTerminal for sessions no layout showed) is terminals only
     * and has no root at all — no explorer, git, search or quick-open list, and main derives no
     * file access from it.
     */
    kind: v.oneOf(WORKSPACE_KINDS),
    root: v.optional(v.absolutePath()),
    sshHost: v.optional(v.string({ max: 500 })),
    /** SSH only: wrap remote shells in tmux so they survive disconnects (off by default). */
    sshTmux: v.optional(v.boolean()),
    /** SSH only: the "remote folders do not update live" note was dismissed. */
    sshNoteDismissed: v.optional(v.boolean()),
    tabs: v.array(tabSchema, { max: STATE_LIMITS.tabsPerWorkspace }),
    activeTabId: v.nullable(v.id()),
    /** Tabs list collapsed in the left sidebar. */
    collapsed: v.boolean(),
    /** Files opened in this workspace, most recent first (quick open ranks them first). */
    recentFiles: v.optional(v.array(v.absolutePath(), { max: 100 })),
  },
  { unknownKeys: 'strip' },
);

const boundsSchema = v.object({
  x: v.number({ int: true }),
  y: v.number({ int: true }),
  width: v.number({ int: true, min: 100, max: 100_000 }),
  height: v.number({ int: true, min: 100, max: 100_000 }),
});

export const appStateSchema = v.object(
  {
    version: v.literal(STATE_VERSION),
    workspaces: v.array(workspaceSchema, { max: STATE_LIMITS.workspaces }),
    activeWorkspaceId: v.nullable(v.id()),
    leftSidebar: v.object({
      width: v.number({ min: SIDEBAR_LIMITS.left.min, max: SIDEBAR_LIMITS.left.max }),
      collapsed: v.boolean(),
    }),
    rightSidebar: v.object({
      width: v.number({ min: SIDEBAR_LIMITS.right.min, max: SIDEBAR_LIMITS.right.max }),
      visible: v.boolean(),
    }),
    window: v.object({
      bounds: v.nullable(boundsSchema),
      maximized: v.boolean(),
      fullscreen: v.boolean(),
    }),
    terminalZoom: v.number({
      int: true,
      min: TERMINAL_ZOOM_LIMITS.min,
      max: TERMINAL_ZOOM_LIMITS.max,
    }),
    /** Explorer expansion state; validated by its owner (shared/explorer/state.ts) so a bad value never discards the layout. */
    explorer: v.optional(v.unknown()),
    /** Command palette: ids of recently run commands, most recent first. */
    paletteRecent: v.optional(v.array(v.string({ min: 1, max: 200 }), { max: 20 })),
  },
  { unknownKeys: 'strip' },
);

export type AppState = v.Infer<typeof appStateSchema>;
export type Workspace = AppState['workspaces'][number];
/** A workspace bound to a folder (local or on an SSH host). */
export type FileWorkspace = Workspace & { readonly kind: 'local' | 'ssh'; readonly root: string };

/** Terminal-only workspaces (recovered sessions, loose terminals) have no folder. */
export function isRootless(kind: WorkspaceKind): boolean {
  return kind === 'sessions' || kind === 'terminals';
}

/** The workspace's folder, or null for a terminal-only workspace. */
export function fileRootOf(workspace: Pick<Workspace, 'kind' | 'root'>): string | null {
  return !isRootless(workspace.kind) && workspace.root !== undefined ? workspace.root : null;
}

export function isFileWorkspace(workspace: Workspace): workspace is FileWorkspace {
  return fileRootOf(workspace) !== null;
}
export type Tab = Workspace['tabs'][number];
export type WindowState = AppState['window'];
/** The part of the state owned by the renderer (everything except the window geometry). */
export type UiState = Omit<AppState, 'version' | 'window'>;

export function defaultAppState(): AppState {
  return {
    version: STATE_VERSION,
    workspaces: [],
    activeWorkspaceId: null,
    leftSidebar: { width: SIDEBAR_LIMITS.left.default, collapsed: false },
    rightSidebar: { width: SIDEBAR_LIMITS.right.default, visible: false },
    window: { bounds: null, maximized: false, fullscreen: false },
    terminalZoom: 0,
  };
}

/**
 * Paths written by older versions may be absolute but not canonical (an SSH folder typed with
 * "..", a trailing slash): every path that crosses IPC must be canonical, so they are normalised
 * lexically here — the same `normalizePath` the UI applies to what people type.
 */
function canonical(path: string, at: string, repairs: StateRepair[] | undefined): string {
  const normalised = normalizePath(path);
  if (normalised !== path)
    repairs?.push({ path: at, problem: `${at}: not a canonical path`, fix: 'normalised' });
  return normalised;
}

function canonicalItem(item: PaneItem, at: string, repairs: StateRepair[] | undefined): PaneItem {
  // A Markdown preview is a view of the file's editor item now, switched in place (owner
  // feedback 5): saved layouts with a separate preview item get the editor item instead.
  if (item.type === 'preview' && fileKind(item.props.path) === 'markdown')
    return canonicalItem(
      {
        id: item.id,
        type: 'editor',
        props: { path: item.props.path, preview: false, view: item.props.mode ?? 'preview' },
      },
      at,
      repairs,
    );
  switch (item.type) {
    case 'terminal': {
      const cwd = canonical(item.props.cwd, `${at}.props.cwd`, repairs);
      return cwd === item.props.cwd ? item : { ...item, props: { ...item.props, cwd } };
    }
    case 'editor':
    case 'preview':
    case 'diff': {
      const path = canonical(item.props.path, `${at}.props.path`, repairs);
      if (path === item.props.path) return item;
      // The spread keeps the props type of this very item.
      return { ...item, props: { ...item.props, path } } as PaneItem;
    }
    case 'search':
      return item;
  }
}

function canonicalLayout(
  node: LayoutNode,
  at: string,
  repairs: StateRepair[] | undefined,
): LayoutNode {
  if (node.type === 'pane') {
    const items = node.items.map((item, index) =>
      canonicalItem(item, `${at}.items[${index}]`, repairs),
    );
    return items.every((item, index) => item === node.items[index]) ? node : { ...node, items };
  }
  const children = node.children.map((child, index) =>
    canonicalLayout(child, `${at}.children[${index}]`, repairs),
  );
  return children.every((child, index) => child === node.children[index])
    ? node
    : { ...node, children };
}

/**
 * A workspace's kind and root must agree: a terminal-only workspace never keeps a root (main
 * would treat it as a folder), and a folder workspace without one cannot be shown at all.
 */
function repairWorkspaceRoot(
  workspace: Workspace,
  at: string,
  repairs: StateRepair[] | undefined,
): Workspace | null {
  const { root, recentFiles } = workspace;
  if (isRootless(workspace.kind)) {
    if (root === undefined && recentFiles === undefined) return workspace;
    const { root: _root, recentFiles: _recent, ...rest } = workspace;
    repairs?.push({
      path: `${at}.root`,
      problem: `${at}: a ${workspace.kind} workspace`,
      fix: 'removed',
    });
    return rest;
  }
  if (root === undefined) {
    repairs?.push({ path: at, problem: `${at}.root: missing`, fix: 'removed' });
    return null;
  }
  const canonicalRoot = canonical(root, `${at}.root`, repairs);
  const files = recentFiles?.map((file, index) =>
    canonical(file, `${at}.recentFiles[${index}]`, repairs),
  );
  return {
    ...workspace,
    root: canonicalRoot,
    ...(files !== undefined ? { recentFiles: [...new Set(files)] } : {}),
  };
}

function repairTab(tab: Tab, at: string, repairs: StateRepair[] | undefined): Tab | null {
  const layout: LayoutNode | null = normalize(canonicalLayout(tab.layout, `${at}.layout`, repairs));
  if (!layout || validateLayout(layout).length > 0) return null;
  const ids = paneIds(layout);
  const activePaneId = ids.includes(tab.activePaneId) ? tab.activePaneId : (ids[0] as string);
  const zoomed = tab.zoomedPaneId !== undefined && ids.includes(tab.zoomedPaneId);
  return {
    id: tab.id,
    layout,
    activePaneId,
    ...(tab.title !== undefined ? { title: tab.title } : {}),
    ...(zoomed ? { zoomedPaneId: tab.zoomedPaneId } : {}),
  };
}

/**
 * Restores referential consistency after parsing: active ids must point at existing entries,
 * layouts must satisfy the tree invariants, and ids must be unique across the whole state
 * (duplicates are dropped rather than guessed). Dropped workspaces and tabs are reported in
 * `repairs` when given.
 */
export function repairAppState(state: AppState, repairs?: StateRepair[]): AppState {
  const seen = new Set<string>();
  const workspaces: Workspace[] = [];
  state.workspaces.forEach((stored, index) => {
    if (seen.has(stored.id)) {
      repairs?.push({ path: `workspaces[${index}]`, problem: 'duplicate id', fix: 'removed' });
      return;
    }
    const workspace = repairWorkspaceRoot(stored, `workspaces[${index}]`, repairs);
    if (!workspace) return;
    seen.add(workspace.id);
    const tabs: Tab[] = [];
    workspace.tabs.forEach((tab, tabIndex) => {
      const repaired = repairTab(tab, `workspaces[${index}].tabs[${tabIndex}]`, repairs);
      if (!repaired || seen.has(repaired.id)) {
        repairs?.push({
          path: `workspaces[${index}].tabs[${tabIndex}]`,
          problem: repaired ? 'duplicate id' : 'invalid layout',
          fix: 'removed',
        });
        return;
      }
      seen.add(repaired.id);
      tabs.push(repaired);
    });
    const activeTabId = tabs.some((tab) => tab.id === workspace.activeTabId)
      ? workspace.activeTabId
      : (tabs[0]?.id ?? null);
    workspaces.push({ ...workspace, tabs, activeTabId });
  });
  const activeWorkspaceId = workspaces.some((w) => w.id === state.activeWorkspaceId)
    ? state.activeWorkspaceId
    : (workspaces[0]?.id ?? null);
  return { ...state, workspaces, activeWorkspaceId };
}

/**
 * Validates a whole state document (from disk or, with version and window filled in by main,
 * from the renderer), repairing individual bad values instead of rejecting everything (see
 * ./repair.ts). Null when it is not an object at all.
 */
export function sanitizeAppState(
  value: unknown,
): { readonly state: AppState; readonly repairs: readonly StateRepair[] } | null {
  const document =
    typeof value === 'object' && value !== null && !Array.isArray(value)
      ? dropRetiredItems(value as JsonObject)
      : value;
  const result = repairDocument(appStateSchema, document, defaultAppState());
  if (!result) return null;
  const repairs = [...result.repairs];
  return { state: repairAppState(result.value, repairs), repairs };
}

export type StateLoadResult =
  | {
      readonly kind: 'ok';
      readonly state: AppState;
      readonly migrated: boolean;
      /** What had to be repaired; empty when the document was valid as stored. */
      readonly repairs: readonly StateRepair[];
    }
  | { readonly kind: 'newer'; readonly version: number }
  | { readonly kind: 'invalid'; readonly reason: string };

export function loadStateDocument(
  value: unknown,
  classify: ClassifySession = () => null,
): StateLoadResult {
  const migrated = migrateDocument(value, {
    currentVersion: STATE_VERSION,
    migrations: stateMigrationsWith(classify),
    versionWhenMissing: null,
  });
  if (migrated.kind !== 'ok') return migrated;
  const sanitized = sanitizeAppState(migrated.doc satisfies JsonObject);
  if (!sanitized) return { kind: 'invalid', reason: 'not a state document' };
  return {
    kind: 'ok',
    state: sanitized.state,
    migrated: migrated.fromVersion !== STATE_VERSION,
    repairs: sanitized.repairs,
  };
}
