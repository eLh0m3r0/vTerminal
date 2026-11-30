/**
 * Workspaces, tabs and layouts (the renderer-owned part of state.json). All layout changes go
 * through the pure functions of @shared/layout; this module only wires them into Zustand and
 * persists the result (debounced) through main.
 */
import { create } from 'zustand';
import type { PaneItem } from '@shared/items';
import {
  addItem,
  allItems,
  createLayout,
  createPane,
  equalize,
  findItem,
  findPane,
  focusNeighbour,
  listPanes,
  moveItem,
  movePane,
  paneIds,
  removeItem,
  resizeDivider,
  resizePane,
  setActiveItem,
  setSplitSizes,
  splitPane,
  updateItem,
  type DropTarget,
  type FocusDirection,
  type LayoutNode,
  type PaneDropTarget,
  type Side,
} from '@shared/layout';
import {
  SIDEBAR_LIMITS,
  STATE_LIMITS,
  TERMINAL_ZOOM_LIMITS,
  clipText,
  type AppState,
  type Tab,
  isRootless,
  type UiState,
  type Workspace,
} from '@shared/state/schema';
import { WORKSPACE_COLORS, type WorkspaceColor } from '@shared/themes/types';
import { bridge } from '../ipc';
import { basename } from '../workbench/paths';
import { pushToast } from './ui';

export type { Tab, Workspace } from '@shared/state/schema';

export const newId = (): string => crypto.randomUUID().replaceAll('-', '');

export function newTerminalItem(cwd: string): PaneItem {
  return { id: newId(), type: 'terminal', props: { sessionId: newId(), cwd } };
}

export const useWorkspaces = create<UiState>(() => ({
  workspaces: [],
  activeWorkspaceId: null,
  leftSidebar: { width: SIDEBAR_LIMITS.left.default, collapsed: false },
  rightSidebar: { width: SIDEBAR_LIMITS.right.default, visible: false },
  terminalZoom: 0,
}));

const get = (): UiState => useWorkspaces.getState();
const set = (partial: Partial<UiState>): void => {
  useWorkspaces.setState(withoutEmptySessionWorkspaces(partial, get()));
};

/**
 * A terminal-only workspace exists for the sessions it shows: once its last tab is closed (or
 * moved away) it goes too. Everything that changes the workspace list goes through `set`.
 */
function withoutEmptySessionWorkspaces(
  partial: Partial<UiState>,
  state: UiState,
): Partial<UiState> {
  const { workspaces: listed } = partial;
  // The loose terminals group always comes after the project workspaces (⌃1–9, drag order).
  const loose = listed?.findIndex((w) => w.kind === 'terminals') ?? -1;
  const workspaces =
    listed && loose >= 0 && loose !== listed.length - 1
      ? [...listed.filter((w) => w.kind !== 'terminals'), listed[loose] as Workspace]
      : listed;
  if (workspaces !== listed) partial = { ...partial, workspaces };
  // With any workspace there is always an active one (QA Q5: recovered sessions after a damaged
  // state.json were listed while the centre said "No workspaces yet").
  if (workspaces && workspaces.length > 0) {
    const wanted =
      partial.activeWorkspaceId !== undefined ? partial.activeWorkspaceId : state.activeWorkspaceId;
    if (!workspaces.some((w) => w.id === wanted))
      partial = { ...partial, activeWorkspaceId: (workspaces[0] as Workspace).id };
  }
  const empty = (w: Workspace): boolean => isRootless(w.kind) && w.tabs.length === 0;
  if (!workspaces?.some(empty)) return partial;
  const kept = workspaces.filter((w) => !empty(w));
  const activeId =
    partial.activeWorkspaceId !== undefined ? partial.activeWorkspaceId : state.activeWorkspaceId;
  if (kept.some((w) => w.id === activeId)) return { ...partial, workspaces: kept };
  const index = workspaces.findIndex((w) => w.id === activeId);
  const fallback = activeId === null ? null : (kept[Math.min(index, kept.length - 1)]?.id ?? null);
  return { ...partial, workspaces: kept, activeWorkspaceId: fallback };
}

// ------------------------------------------------------------------------------------------
// Persistence
// ------------------------------------------------------------------------------------------
let saveTimer: number | null = null;

function snapshot(state: UiState): UiState {
  const { workspaces, activeWorkspaceId, leftSidebar, rightSidebar, terminalZoom, paletteRecent } =
    state;
  return {
    workspaces,
    activeWorkspaceId,
    leftSidebar,
    rightSidebar,
    terminalZoom,
    ...(paletteRecent ? { paletteRecent } : {}),
  };
}

/** Sends the current state to main right away (e.g. before main needs to see a new workspace). */
export function flushState(): void {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  bridge.state.save(snapshot(get()));
}

export function hydrateWorkspaces(state: AppState): void {
  set(snapshot(state));
  useWorkspaces.subscribe((next, previous) => {
    if (
      next.workspaces === previous.workspaces &&
      next.activeWorkspaceId === previous.activeWorkspaceId &&
      next.leftSidebar === previous.leftSidebar &&
      next.rightSidebar === previous.rightSidebar &&
      next.terminalZoom === previous.terminalZoom &&
      next.paletteRecent === previous.paletteRecent
    ) {
      return;
    }
    if (saveTimer !== null) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flushState, 150);
  });
  window.addEventListener('beforeunload', flushState);
}

// ------------------------------------------------------------------------------------------
// Selectors
// ------------------------------------------------------------------------------------------
export interface TabLocation {
  readonly workspace: Workspace;
  readonly tab: Tab;
}

export function activeWorkspace(state: UiState = get()): Workspace | null {
  return state.workspaces.find((w) => w.id === state.activeWorkspaceId) ?? null;
}

export function activeTab(state: UiState = get()): TabLocation | null {
  const workspace = activeWorkspace(state);
  const tab = workspace?.tabs.find((t) => t.id === workspace.activeTabId);
  return workspace && tab ? { workspace, tab } : null;
}

export function findTab(tabId: string, state: UiState = get()): TabLocation | null {
  for (const workspace of state.workspaces) {
    const tab = workspace.tabs.find((t) => t.id === tabId);
    if (tab) return { workspace, tab };
  }
  return null;
}

export interface ItemLocation extends TabLocation {
  readonly paneId: string;
  readonly item: PaneItem;
}

export function locateItem(itemId: string, state: UiState = get()): ItemLocation | null {
  for (const workspace of state.workspaces) {
    for (const tab of workspace.tabs) {
      const found = findItem(tab.layout, itemId);
      if (found) return { workspace, tab, paneId: found.pane.id, item: found.item };
    }
  }
  return null;
}

/** Every terminal session id referenced by any layout. */
export function allSessionIds(state: UiState = get()): string[] {
  const ids: string[] = [];
  for (const workspace of state.workspaces) {
    for (const tab of workspace.tabs) {
      for (const item of allItems(tab.layout))
        if (item.type === 'terminal') ids.push(item.props.sessionId);
    }
  }
  return ids;
}

export function terminalItems(tab: Tab): PaneItem[] {
  return allItems(tab.layout).filter((item) => item.type === 'terminal');
}

// ------------------------------------------------------------------------------------------
// Internal update helpers
// ------------------------------------------------------------------------------------------
function updateWorkspace(id: string, fn: (workspace: Workspace) => Workspace): void {
  set({ workspaces: get().workspaces.map((w) => (w.id === id ? fn(w) : w)) });
}

function updateTab(tabId: string, fn: (tab: Tab) => Tab | null): void {
  const location = findTab(tabId);
  if (!location) return;
  updateWorkspace(location.workspace.id, (workspace) => {
    const tabs: Tab[] = [];
    for (const tab of workspace.tabs) {
      if (tab.id !== tabId) {
        tabs.push(tab);
        continue;
      }
      const next = fn(tab);
      if (next) tabs.push(next);
    }
    const activeTabId = tabs.some((t) => t.id === workspace.activeTabId)
      ? workspace.activeTabId
      : neighbourTabId(workspace.tabs, tabId, tabs);
    return { ...workspace, tabs, activeTabId };
  });
}

function neighbourTabId(
  before: readonly Tab[],
  removedId: string,
  after: readonly Tab[],
): string | null {
  const index = before.findIndex((t) => t.id === removedId);
  return (after[Math.min(index, after.length - 1)] ?? after[after.length - 1])?.id ?? null;
}

/** Applies a layout change; a null layout closes the tab. Keeps activePaneId/zoom consistent. */
function setLayout(
  tabId: string,
  fn: (layout: LayoutNode, tab: Tab) => LayoutNode | null,
  focusPaneId?: string,
): void {
  updateTab(tabId, (tab) => {
    const layout = fn(tab.layout, tab);
    if (!layout) return null;
    if (layout === tab.layout && focusPaneId === undefined) return tab;
    const ids = paneIds(layout);
    const wanted = focusPaneId ?? tab.activePaneId;
    const activePaneId = ids.includes(wanted) ? wanted : (ids[0] as string);
    const zoomed =
      tab.zoomedPaneId !== undefined && ids.includes(tab.zoomedPaneId)
        ? tab.zoomedPaneId
        : undefined;
    return {
      id: tab.id,
      layout,
      activePaneId,
      ...(tab.title !== undefined ? { title: tab.title } : {}),
      ...(zoomed !== undefined ? { zoomedPaneId: zoomed } : {}),
    };
  });
}

function nextColor(workspaces: readonly Workspace[]): WorkspaceColor {
  const used = new Set(workspaces.map((w) => w.color));
  return (
    WORKSPACE_COLORS.find((color) => !used.has(color)) ??
    WORKSPACE_COLORS[workspaces.length % WORKSPACE_COLORS.length] ??
    'blue'
  );
}

// ------------------------------------------------------------------------------------------
// Workspace actions (pure state; session side effects live in workbench/actions.ts)
// ------------------------------------------------------------------------------------------
/** state.json holds at most this many workspaces; say so instead of creating more. */
function roomForWorkspace(): boolean {
  if (get().workspaces.length < STATE_LIMITS.workspaces) return true;
  pushToast({
    level: 'warning',
    key: 'workspaces.limitReached',
    params: { count: STATE_LIMITS.workspaces },
  });
  return false;
}

const workspaceName = (name: string): string => clipText(name, STATE_LIMITS.workspaceName);

/** Null when the workspace limit is reached (the user is told). */
export function createWorkspace(root: string, withTerminal: boolean): Workspace | null {
  if (!roomForWorkspace()) return null;
  const tab = withTerminal ? createTab(root) : null;
  const workspace: Workspace = {
    id: newId(),
    // A folder name may be 255 characters long; "/" has none.
    name: workspaceName(basename(root) || root),
    color: nextColor(get().workspaces),
    kind: 'local',
    root,
    tabs: tab ? [tab] : [],
    activeTabId: tab?.id ?? null,
    collapsed: false,
  };
  set({ workspaces: [...get().workspaces, workspace], activeWorkspaceId: workspace.id });
  return workspace;
}

/** An SSH workspace (SPEC §7) with one terminal in its remote root; null at the limit. */
export function createSshWorkspace(sshHost: string, root: string, name: string): Workspace | null {
  if (!roomForWorkspace()) return null;
  const tab = createTab(root);
  const workspace: Workspace = {
    id: newId(),
    name: workspaceName(name) || workspaceName(sshHost),
    color: nextColor(get().workspaces),
    kind: 'ssh',
    root,
    sshHost,
    tabs: [tab],
    activeTabId: tab.id,
    collapsed: false,
  };
  set({ workspaces: [...get().workspaces, workspace], activeWorkspaceId: workspace.id });
  return workspace;
}

/** A daemon session that no layout shows. */
export interface OrphanSession {
  readonly sessionId: string;
  readonly cwd: string;
  /** What it runs (shell or foreground program), and whether it is an SSH session. */
  readonly program: string;
  readonly remote: boolean;
  /** An SSH session's destination, when known. */
  readonly host?: string | undefined;
}

/**
 * Gives every orphaned session a tab (a terminal showing it) in a terminal-only "Recovered
 * sessions" workspace — one for this Mac (`host` undefined) and one per SSH host, so each
 * session stays on its own host — created when needed but never activated. Returns the
 * workspace id, or null when there was no room (the user is told; the sessions keep running).
 */
export function recoverSessions(
  name: string,
  orphans: readonly OrphanSession[],
  host?: string,
): string | null {
  if (orphans.length === 0) return null;
  const tabs = orphans.map((orphan): Tab => {
    const paneId = newId();
    const item: PaneItem = {
      id: newId(),
      type: 'terminal',
      props: {
        sessionId: orphan.sessionId,
        cwd: orphan.cwd,
        recovered: {
          program: orphan.program,
          remote: orphan.remote,
          ...(orphan.host !== undefined ? { host: orphan.host } : {}),
        },
      },
    };
    return { id: newId(), layout: createLayout(paneId, item), activePaneId: paneId };
  });
  const existing = get().workspaces.find((w) => w.kind === 'sessions' && w.sshHost === host);
  if (existing) {
    const room = STATE_LIMITS.tabsPerWorkspace - existing.tabs.length;
    if (room < tabs.length) roomForTab(existing.id);
    if (room <= 0) return null;
    updateWorkspace(existing.id, (w) => ({ ...w, tabs: [...w.tabs, ...tabs.slice(0, room)] }));
    return existing.id;
  }
  if (!roomForWorkspace()) return null;
  const kept = tabs.slice(0, STATE_LIMITS.tabsPerWorkspace);
  const workspace: Workspace = {
    id: newId(),
    name: workspaceName(name),
    color: 'gray',
    kind: 'sessions',
    ...(host !== undefined ? { sshHost: host } : {}),
    tabs: kept,
    activeTabId: kept[0]?.id ?? null,
    collapsed: false,
  };
  set({ workspaces: [...get().workspaces, workspace] });
  return workspace.id;
}

export function setSshTmux(id: string, enabled: boolean): void {
  updateWorkspace(id, (w) => ({ ...w, sshTmux: enabled }));
}

export function dismissSshNote(id: string): void {
  updateWorkspace(id, (w) => ({ ...w, sshNoteDismissed: true }));
}

/** The built-in group of loose terminals (File › New Terminal), if it has any. */
export function terminalsWorkspace(state: UiState = get()): Workspace | null {
  return state.workspaces.find((w) => w.kind === 'terminals') ?? null;
}

/**
 * Opens a loose terminal in `cwd`: a tab of the built-in terminals group (created on demand,
 * after the project workspaces, and gone again with its last tab). Returns the tab id.
 */
export function addLooseTerminal(cwd: string, name: string): string {
  const tab = createTab(cwd);
  const existing = terminalsWorkspace();
  if (existing) {
    addTab(existing.id, tab);
    return tab.id;
  }
  const workspace: Workspace = {
    id: newId(),
    name: workspaceName(name),
    color: 'gray',
    kind: 'terminals',
    tabs: [tab],
    activeTabId: tab.id,
    collapsed: false,
  };
  set({ workspaces: [...get().workspaces, workspace], activeWorkspaceId: workspace.id });
  return tab.id;
}

export function createTab(cwd: string): Tab {
  const paneId = newId();
  return { id: newId(), layout: createLayout(paneId, newTerminalItem(cwd)), activePaneId: paneId };
}

export function selectWorkspace(id: string): void {
  if (get().workspaces.some((w) => w.id === id)) set({ activeWorkspaceId: id });
}

export function renameWorkspace(id: string, name: string): void {
  const trimmed = name.trim();
  if (trimmed) updateWorkspace(id, (w) => ({ ...w, name: workspaceName(trimmed) }));
}

export function setWorkspaceColor(id: string, color: WorkspaceColor): void {
  updateWorkspace(id, (w) => ({ ...w, color }));
}

export function setWorkspaceRecentFiles(id: string, recentFiles: readonly string[]): void {
  updateWorkspace(id, (w) => ({ ...w, recentFiles: [...recentFiles] }));
}

export function toggleWorkspaceCollapsed(id: string): void {
  updateWorkspace(id, (w) => ({ ...w, collapsed: !w.collapsed }));
}

export function moveWorkspace(id: string, toIndex: number): void {
  const list = [...get().workspaces];
  const from = list.findIndex((w) => w.id === id);
  if (from < 0) return;
  const [moved] = list.splice(from, 1);
  if (!moved) return;
  list.splice(Math.max(0, Math.min(toIndex, list.length)), 0, moved);
  set({ workspaces: list });
}

export function removeWorkspace(id: string): void {
  const before = get().workspaces;
  const workspaces = before.filter((w) => w.id !== id);
  const index = before.findIndex((w) => w.id === id);
  const activeWorkspaceId =
    get().activeWorkspaceId === id
      ? (workspaces[Math.min(index, workspaces.length - 1)]?.id ?? null)
      : get().activeWorkspaceId;
  set({ workspaces, activeWorkspaceId });
}

export function cycleWorkspace(step: 1 | -1): void {
  const { workspaces, activeWorkspaceId } = get();
  if (workspaces.length === 0) return;
  const index = workspaces.findIndex((w) => w.id === activeWorkspaceId);
  const next = workspaces[(index + step + workspaces.length) % workspaces.length];
  if (next) set({ activeWorkspaceId: next.id });
}

// ------------------------------------------------------------------------------------------
// Tab actions
// ------------------------------------------------------------------------------------------
/** state.json holds at most this many tabs per workspace; say so instead of adding more. */
function roomForTab(workspaceId: string): boolean {
  const workspace = get().workspaces.find((w) => w.id === workspaceId);
  if (!workspace || workspace.tabs.length < STATE_LIMITS.tabsPerWorkspace) return true;
  pushToast({
    level: 'warning',
    key: 'tabs.limitReached',
    params: { count: STATE_LIMITS.tabsPerWorkspace },
  });
  return false;
}

export function addTab(workspaceId: string, tab: Tab, index?: number): void {
  if (!roomForTab(workspaceId)) return;
  updateWorkspace(workspaceId, (w) => {
    const tabs = [...w.tabs];
    tabs.splice(index ?? tabs.length, 0, tab);
    return { ...w, tabs, activeTabId: tab.id };
  });
  set({ activeWorkspaceId: workspaceId });
}

export function selectTab(tabId: string): void {
  const location = findTab(tabId);
  if (!location) return;
  updateWorkspace(location.workspace.id, (w) => ({ ...w, activeTabId: tabId }));
  set({ activeWorkspaceId: location.workspace.id });
}

export function renameTab(tabId: string, title: string): void {
  const trimmed = clipText(title.trim(), STATE_LIMITS.tabTitle);
  updateTab(tabId, (tab) => {
    const { title: _old, ...rest } = tab;
    return trimmed ? { ...rest, title: trimmed } : rest;
  });
}

/**
 * The machine a workspace's files and shells live on (a recovered-sessions workspace has the
 * host of its sessions). A tab belongs to it: its terminals run there and its editors' documents
 * are keyed by it, so it only moves between workspaces of the same machine (a local editor would
 * re-open on the remote host, a local shell sit in an SSH workspace).
 */
function machineOf(workspace: Workspace): string {
  return workspace.sshHost !== undefined ? `ssh:${workspace.sshHost}` : 'local';
}

/** A workspace without a folder takes terminals only (recovered sessions, loose terminals). */
export function isTerminalsOnly(workspace: Workspace): boolean {
  return isRootless(workspace.kind);
}

/** Workspaces with a folder, most recently active first (where files from a terminal-only go). */
let recentFileWorkspaces: readonly string[] = [];
useWorkspaces.subscribe((next, previous) => {
  if (next.activeWorkspaceId === previous.activeWorkspaceId) return;
  const workspace = activeWorkspace(next);
  if (workspace && !isTerminalsOnly(workspace))
    recentFileWorkspaces = [
      workspace.id,
      ...recentFileWorkspaces.filter((id) => id !== workspace.id),
    ].slice(0, STATE_LIMITS.workspaces);
});

/**
 * Where an editor, diff or Settings opened from the active workspace goes: the active workspace
 * itself unless it takes terminals only; then the workspace with a folder used last — on the
 * same machine (`sameMachine`, files: a path from a remote session's terminal means that host),
 * else the first such workspace in the sidebar. Null: there is none.
 */
export function fileWorkspace(sameMachine: boolean, state: UiState = get()): Workspace | null {
  const active = activeWorkspace(state);
  if (active && !isTerminalsOnly(active)) return active;
  const fits = (workspace: Workspace): boolean =>
    !isTerminalsOnly(workspace) &&
    (!sameMachine || active === null || machineOf(workspace) === machineOf(active));
  for (const id of recentFileWorkspaces) {
    const recent = state.workspaces.find((w) => w.id === id);
    if (recent && fits(recent)) return recent;
  }
  return state.workspaces.find(fits) ?? null;
}

/**
 * Why a tab may not move from one workspace into another (null: it may): another machine, or a
 * terminal-only workspace (recovered sessions, loose terminals) receiving a file item that has no folder there.
 */
export function tabMoveProblem(
  tab: Tab,
  from: Workspace,
  to: Workspace,
): 'otherMachine' | 'terminalsOnly' | null {
  if (from.id === to.id) return null;
  if (machineOf(from) !== machineOf(to)) return 'otherMachine';
  if (isTerminalsOnly(to) && !allItems(tab.layout).every((item) => item.type === 'terminal'))
    return 'terminalsOnly';
  return null;
}

export function acceptsTab(tab: Tab, from: Workspace, to: Workspace): boolean {
  return tabMoveProblem(tab, from, to) === null;
}

/** Moves a tab within or across workspaces (`index` in the target workspace's tab list). */
export function moveTab(tabId: string, workspaceId: string, index: number): void {
  const location = findTab(tabId);
  const target = get().workspaces.find((w) => w.id === workspaceId);
  if (!location || !target) return;
  const problem = tabMoveProblem(location.tab, location.workspace, target);
  if (problem === 'otherMachine')
    pushToast({ level: 'info', key: 'tabs.otherMachine', params: { name: target.name } });
  if (problem !== null) return;
  if (location.workspace.id !== workspaceId && !roomForTab(workspaceId)) return;
  const { tab } = location;
  const workspaces = get().workspaces.map((w) => {
    let tabs = w.tabs;
    if (w.id === location.workspace.id) tabs = tabs.filter((t) => t.id !== tabId);
    if (w.id === workspaceId) {
      const sourceIndex = location.workspace.tabs.findIndex((t) => t.id === tabId);
      const adjusted = w.id === location.workspace.id && sourceIndex < index ? index - 1 : index;
      tabs = [...tabs];
      tabs.splice(Math.max(0, Math.min(adjusted, tabs.length)), 0, tab);
    }
    let activeTabId = w.activeTabId;
    if (w.id === workspaceId) activeTabId = tabId;
    else if (w.id === location.workspace.id && w.activeTabId === tabId)
      activeTabId = neighbourTabId(w.tabs, tabId, tabs);
    return { ...w, tabs, activeTabId };
  });
  set({ workspaces, activeWorkspaceId: workspaceId });
}

export function cycleTab(step: 1 | -1): void {
  const workspace = activeWorkspace();
  if (!workspace || workspace.tabs.length === 0) return;
  const index = workspace.tabs.findIndex((t) => t.id === workspace.activeTabId);
  const next = workspace.tabs[(index + step + workspace.tabs.length) % workspace.tabs.length];
  if (next) selectTab(next.id);
}

// ------------------------------------------------------------------------------------------
// Pane / item actions
// ------------------------------------------------------------------------------------------
export function focusPane(tabId: string, paneId: string): void {
  updateTab(tabId, (tab) =>
    tab.activePaneId === paneId || !findPane(tab.layout, paneId)
      ? tab
      : { ...tab, activePaneId: paneId },
  );
}

export function activateItem(tabId: string, paneId: string, itemId: string): void {
  setLayout(tabId, (layout) => setActiveItem(layout, paneId, itemId), paneId);
}

export function splitWith(tabId: string, targetPaneId: string, side: Side, item: PaneItem): string {
  const paneId = newId();
  setLayout(
    tabId,
    (layout) => splitPane(layout, targetPaneId, side, createPane(paneId, item), newId),
    paneId,
  );
  updateTab(tabId, (tab) => {
    const { zoomedPaneId: _z, ...rest } = tab;
    return rest;
  });
  return paneId;
}

export function addItemToPane(tabId: string, paneId: string, item: PaneItem): void {
  setLayout(tabId, (layout) => addItem(layout, paneId, item), paneId);
}

export function replaceItemProps(itemId: string, updater: (item: PaneItem) => PaneItem): void {
  const location = locateItem(itemId);
  if (!location) return;
  setLayout(location.tab.id, (layout) => updateItem(layout, itemId, updater));
}

/** Removes an item (closing the pane/tab when it was the last one). */
export function removeItemFromLayout(itemId: string): void {
  const location = locateItem(itemId);
  if (!location) return;
  setLayout(location.tab.id, (layout) => removeItem(layout, itemId));
}

/** Takes an item out of its pane (nothing is closed) into a new tab right after its own. */
export function moveItemToNewTab(itemId: string): void {
  const location = locateItem(itemId);
  if (!location) return;
  const { workspace, tab, item } = location;
  const paneId = newId();
  setLayout(tab.id, (layout) => removeItem(layout, itemId));
  const index = workspace.tabs.findIndex((candidate) => candidate.id === tab.id) + 1;
  addTab(
    workspace.id,
    { id: newId(), layout: createLayout(paneId, item), activePaneId: paneId },
    index,
  );
}

export function moveItemTo(tabId: string, itemId: string, target: DropTarget): void {
  setLayout(tabId, (layout) => moveItem(layout, itemId, target, newId));
  const location = locateItem(itemId);
  if (location) focusPane(tabId, location.paneId);
}

export function movePaneTo(tabId: string, paneId: string, target: PaneDropTarget): void {
  setLayout(tabId, (layout) => movePane(layout, paneId, target, newId));
  const tab = findTab(tabId)?.tab;
  if (tab && findPane(tab.layout, paneId)) focusPane(tabId, paneId);
  else if (tab) focusPane(tabId, target.paneId);
}

export function focusNeighbourPane(direction: FocusDirection): boolean {
  const location = activeTab();
  if (!location || location.tab.zoomedPaneId !== undefined) return false;
  const next = focusNeighbour(location.tab.layout, location.tab.activePaneId, direction);
  if (!next) return false;
  focusPane(location.tab.id, next);
  return true;
}

/** Keyboard resize step as a fraction of the pane area. */
const KEYBOARD_RESIZE_STEP = 0.03;
export const MIN_PANE_FRACTION = 0.08;

export function resizeActivePane(direction: FocusDirection): void {
  const location = activeTab();
  if (!location) return;
  setLayout(location.tab.id, (layout) =>
    resizePane(
      layout,
      location.tab.activePaneId,
      direction,
      KEYBOARD_RESIZE_STEP,
      MIN_PANE_FRACTION,
    ),
  );
}

export function dragDivider(
  tabId: string,
  splitId: string,
  index: number,
  delta: number,
  minFraction: number,
): void {
  setLayout(tabId, (layout) => resizeDivider(layout, splitId, index, delta, minFraction));
}

export function setSizes(tabId: string, splitId: string, sizes: readonly number[]): void {
  setLayout(tabId, (layout) => setSplitSizes(layout, splitId, sizes));
}

export function equalizeSplit(tabId: string, splitId: string): void {
  setLayout(tabId, (layout) => equalize(layout, splitId));
}

/** Equalises every split of the tab. */
export function equalizeAll(tabId: string): void {
  setLayout(tabId, (layout) => {
    let next = layout;
    const visit = (node: LayoutNode): void => {
      if (node.type !== 'split') return;
      next = equalize(next, node.id);
      node.children.forEach(visit);
    };
    visit(layout);
    return next;
  });
}

export function toggleZoom(tabId: string): void {
  updateTab(tabId, (tab) => {
    if (tab.zoomedPaneId !== undefined) {
      const { zoomedPaneId: _z, ...rest } = tab;
      return rest;
    }
    return listPanes(tab.layout).length > 1 ? { ...tab, zoomedPaneId: tab.activePaneId } : tab;
  });
}

export function cycleItem(step: 1 | -1): void {
  const location = activeTab();
  if (!location) return;
  const pane = findPane(location.tab.layout, location.tab.activePaneId);
  if (!pane || pane.items.length < 2) return;
  const index = pane.items.findIndex((item) => item.id === pane.activeItemId);
  const next = pane.items[(index + step + pane.items.length) % pane.items.length];
  if (next) activateItem(location.tab.id, pane.id, next.id);
}

// ------------------------------------------------------------------------------------------
// Chrome
// ------------------------------------------------------------------------------------------
const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export function setLeftSidebar(patch: Partial<UiState['leftSidebar']>): void {
  const current = get().leftSidebar;
  const width = clamp(
    patch.width ?? current.width,
    SIDEBAR_LIMITS.left.min,
    SIDEBAR_LIMITS.left.max,
  );
  set({ leftSidebar: { ...current, ...patch, width } });
}

export function setRightSidebar(patch: Partial<UiState['rightSidebar']>): void {
  const current = get().rightSidebar;
  const width = clamp(
    patch.width ?? current.width,
    SIDEBAR_LIMITS.right.min,
    SIDEBAR_LIMITS.right.max,
  );
  set({ rightSidebar: { ...current, ...patch, width } });
}

export function changeTerminalZoom(delta: number | 'reset'): void {
  const zoom =
    delta === 'reset'
      ? 0
      : clamp(get().terminalZoom + delta, TERMINAL_ZOOM_LIMITS.min, TERMINAL_ZOOM_LIMITS.max);
  set({ terminalZoom: zoom });
}
