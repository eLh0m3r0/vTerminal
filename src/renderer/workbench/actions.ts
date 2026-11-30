/**
 * User-level actions with side effects (dialogs, sessions, IPC). Commands, menus and UI controls
 * all call these, so every entry point behaves identically.
 */
import type { PaneItem } from '@shared/items';
import { allItems, findPane, listPanes, type LayoutNode, type Side } from '@shared/layout';
import { fileRootOf, type Workspace } from '@shared/state/schema';
import { userHome } from '../app/appInfo';
import { bridge, call } from '../ipc';
import { definitionFor } from '../items/registry';
import { runsForegroundProgram, useSessions } from '../store/sessions';
import { useSettings } from '../store/settings';
import { pushToast, startRename } from '../store/ui';
import {
  activeTab,
  activeWorkspace,
  addTab,
  createTab,
  createWorkspace,
  findTab,
  flushState,
  locateItem,
  newId,
  newTerminalItem,
  removeItemFromLayout,
  removeWorkspace,
  selectWorkspace,
  splitWith,
  useWorkspaces,
  type Tab,
} from '../store/workspace';
import { tildify } from './paths';
import { reportError } from './report';
import { userMessage } from './errors';

/**
 * Where a new terminal of the workspace starts: its folder, or for a terminal-only workspace
 * (which has none) the home folder — a cwd is not file access, only where the shell starts.
 */
export function terminalHome(workspace: Workspace, home: string = userHome()): string {
  return fileRootOf(workspace) ?? home;
}

export function runMainCommand(commandId: string): void {
  call(bridge.app.runCommand(commandId)).catch((error: unknown) => {
    reportError('notices.openFailed', { target: commandId, message: userMessage(error) }, error);
  });
}

// ------------------------------------------------------------------------------------------
// Workspaces
// ------------------------------------------------------------------------------------------
/**
 * Adds (or focuses) the workspace for a folder; asks for the folder when none is given. Returns
 * the workspace's id (null when nothing was opened). `withTerminal: false` adds it without a
 * first terminal (a loose terminal moves there instead).
 */
export async function openFolderAsWorkspace(
  path?: string,
  options: { readonly withTerminal?: boolean } = {},
): Promise<string | null> {
  try {
    const picked = path ?? (await call(bridge.workspaces.pickFolder()));
    if (picked === null) return null;
    const folder = await call(bridge.workspaces.inspectFolder(picked));
    if (!folder?.isDirectory) {
      reportError('workspaces.rootMissing', { path: picked });
      return null;
    }
    const existing = useWorkspaces
      .getState()
      .workspaces.find((w) => fileRootOf(w) === folder.path && w.kind === 'local');
    if (existing) {
      selectWorkspace(existing.id);
      return existing.id;
    }
    // `~`, `/` and the like are allowed, but only once the user has seen what that means.
    // Main decided it by identity: `/USERS/me` or `/System/Volumes/Data/Users/me` is `~`.
    const home = userHome();
    const reason = folder.broad;
    if (
      reason !== null &&
      !(await call(
        bridge.dialogs.confirm({ kind: 'broadRoot', path: tildify(folder.path, home), reason }),
      ))
    )
      return null;
    const workspace = createWorkspace(folder.path, options.withTerminal ?? true);
    flushState();
    return workspace?.id ?? null;
  } catch (error) {
    reportError('notices.openFailed', { target: path ?? '', message: userMessage(error) }, error);
    return null;
  }
}

function terminalSessionsOf(layouts: readonly LayoutNode[]): string[] {
  return layouts.flatMap((layout) =>
    allItems(layout).flatMap((item) => (item.type === 'terminal' ? [item.props.sessionId] : [])),
  );
}

export async function closeWorkspace(workspaceId: string): Promise<void> {
  const workspace = useWorkspaces.getState().workspaces.find((w) => w.id === workspaceId);
  if (!workspace) return;
  const sessions = terminalSessionsOf(workspace.tabs.map((tab) => tab.layout));
  const infos = useSessions.getState().infos;
  const running = sessions.some((id) => infos[id]?.status === 'running');
  if (
    running &&
    !(await call(bridge.dialogs.confirm({ kind: 'closeWorkspace', name: workspace.name })))
  )
    return;
  // One batch: every item is asked first (Save / Don't Save / Cancel), and a Cancel anywhere
  // keeps the whole workspace — no tab closed, no session ended. Items opened while a sheet was
  // up are closed the same way before the workspace goes (none may leak a controller).
  for (;;) {
    const current = useWorkspaces.getState().workspaces.find((w) => w.id === workspaceId);
    if (!current) return;
    const items = current.tabs.flatMap((tab) => allItems(tab.layout));
    if (items.length === 0) break;
    if (!(await closeItems(items, true))) return;
  }
  removeWorkspace(workspaceId);
}

export function revealWorkspace(workspaceId: string): void {
  const workspace = useWorkspaces.getState().workspaces.find((w) => w.id === workspaceId);
  const root = workspace ? fileRootOf(workspace) : null;
  if (!workspace || root === null) return;
  call(bridge.workspaces.revealInFinder(root)).catch((error: unknown) => {
    reportError('notices.openFailed', { target: root, message: userMessage(error) }, error);
  });
}

export function renameActiveWorkspace(): void {
  const workspace = activeWorkspace();
  if (workspace) startRename('workspace', workspace.id);
}

// ------------------------------------------------------------------------------------------
// Tabs
// ------------------------------------------------------------------------------------------
export function newTab(workspaceId?: string): void {
  const workspace = workspaceId
    ? useWorkspaces.getState().workspaces.find((w) => w.id === workspaceId)
    : activeWorkspace();
  if (!workspace) return;
  addTab(workspace.id, createTab(terminalHome(workspace)));
  flushState();
}

export async function closeTab(tabId: string): Promise<void> {
  const location = findTab(tabId);
  if (!location) return;
  await closeItems(allItems(location.tab.layout), false);
}

/** Same layout with fresh terminals in the same working directories. */
export function duplicateTab(tabId: string): void {
  const location = findTab(tabId);
  if (!location) return;
  const infos = useSessions.getState().infos;
  const clone = (node: LayoutNode): LayoutNode => {
    if (node.type === 'split') return { ...node, id: newId(), children: node.children.map(clone) };
    let activeItemId = '';
    const items = node.items.map((item): PaneItem => {
      const copy: PaneItem =
        item.type === 'terminal'
          ? newTerminalItem(infos[item.props.sessionId]?.cwd ?? item.props.cwd)
          : { ...item, id: newId() };
      if (item.id === node.activeItemId) activeItemId = copy.id;
      return copy;
    });
    return {
      type: 'pane',
      id: newId(),
      items,
      activeItemId: activeItemId || (items[0] as PaneItem).id,
    };
  };
  const layout = clone(location.tab.layout);
  const tab: Tab = {
    id: newId(),
    layout,
    activePaneId: (listPanes(layout)[0] as { id: string }).id,
    ...(location.tab.title !== undefined ? { title: location.tab.title } : {}),
  };
  const index = location.workspace.tabs.findIndex((t) => t.id === tabId) + 1;
  addTab(location.workspace.id, tab, index);
  flushState();
}

export function renameActiveTab(): void {
  const location = activeTab();
  if (location) startRename('tab', location.tab.id);
}

// ------------------------------------------------------------------------------------------
// Panes and items
// ------------------------------------------------------------------------------------------
/** Working directory of the terminal shown in a pane (falls back to the workspace root). */
export function paneCwd(tabId: string, paneId: string): string | null {
  const location = findTab(tabId);
  if (!location) return null;
  const pane = findPane(location.tab.layout, paneId);
  const item = pane?.items.find((i) => i.id === pane.activeItemId);
  if (item?.type === 'terminal') {
    return useSessions.getState().infos[item.props.sessionId]?.cwd ?? item.props.cwd;
  }
  return terminalHome(location.workspace);
}

/**
 * Whether the pane can be split along `side` with both halves keeping the room a split needs
 * (`workbench.minSplitWidth` wide; twice the 140 px minimum high). Unknown size: yes.
 */
export function roomToSplitPane(paneId: string, side: Side): boolean {
  const element = document.querySelector(`[data-pane="${paneId}"]`);
  if (!element) return true;
  const { width, height } = element.getBoundingClientRect();
  if (side === 'left' || side === 'right')
    return (width - 1) / 2 >= useSettings.getState().values['workbench.minSplitWidth'];
  return (height - 1) / 2 >= 140;
}

/**
 * ⌘D / ⇧⌘D (QA Q3): the same no-room rule as opening files. Without room the split is not made
 * silently off-screen: a notice says why and offers "Split Anyway" (the pane area then scrolls
 * and the new pane is scrolled into view). `force` splits regardless.
 */
export function splitActivePane(side: Side, force = false): void {
  const location = activeTab();
  if (!location) return;
  const paneId = location.tab.activePaneId;
  if (!force && !roomToSplitPane(paneId, side)) {
    pushToast({
      level: 'info',
      key: side === 'bottom' || side === 'top' ? 'panes.noRoomBelow' : 'panes.noRoomBeside',
      params: { width: useSettings.getState().values['workbench.minSplitWidth'] },
      action: {
        key: 'panes.splitAnyway',
        run: () => {
          if (activeTab()?.tab.activePaneId === paneId) splitActivePane(side, true);
        },
      },
    });
    return;
  }
  const cwd = paneCwd(location.tab.id, paneId) ?? terminalHome(location.workspace);
  splitWith(location.tab.id, paneId, side, newTerminalItem(cwd));
}

/** Closes items, asking per item type (e.g. running processes) unless `force`. */
export async function closeItems(items: readonly PaneItem[], force: boolean): Promise<boolean> {
  for (const item of items) {
    const definition = definitionFor(item);
    if (definition.beforeClose && !(await definition.beforeClose(item, force))) return false;
  }
  for (const item of items) {
    removeItemFromLayout(item.id);
    definitionFor(item).onClosed?.(item);
  }
  return true;
}

export async function closeItem(itemId: string, force = false): Promise<void> {
  const location = locateItem(itemId);
  if (location) await closeItems([location.item], force);
}

export async function closeActiveItem(): Promise<void> {
  const location = activeTab();
  if (!location) return;
  const pane = findPane(location.tab.layout, location.tab.activePaneId);
  const item = pane?.items.find((i) => i.id === pane.activeItemId);
  if (item) await closeItem(item.id);
}

export async function closePane(tabId: string, paneId: string): Promise<void> {
  const location = findTab(tabId);
  const pane = location ? findPane(location.tab.layout, paneId) : null;
  if (pane) await closeItems(pane.items, false);
}

/** Confirmation for closing a terminal whose foreground process is not the shell. */
export async function confirmCloseTerminal(
  sessionId: string,
  force: boolean,
  enabled: boolean,
): Promise<boolean> {
  const info = useSessions.getState().infos[sessionId];
  if (force || !enabled || !runsForegroundProgram(info) || !info?.foreground) return true;
  try {
    return await call(bridge.dialogs.confirm({ kind: 'closeRunning', process: info.foreground }));
  } catch (error) {
    reportError(
      'notices.openFailed',
      { target: info.foreground, message: userMessage(error) },
      error,
    );
    return false;
  }
}
