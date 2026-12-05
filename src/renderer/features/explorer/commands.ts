/**
 * Explorer command handlers. Commands act on the selection of the visible explorer (the active
 * workspace's tree) — and only on paths inside that tree. The actions themselves load with the
 * explorer (`actions.ts`); the row/background context menu is in `contextMenu.ts`.
 */
import { dirname, isInside, normalizePath } from '@shared/explorer/paths';
import { fileRootOf } from '@shared/state/schema';
import { userHome } from '../../app/appInfo';
import { isExpandable, rowKey } from '@shared/explorer/tree';
import type { ExplorerEntry } from '@shared/explorer/types';
import { registerCommandHandlers } from '../../commands/registry';
import { bridge, call } from '../../ipc';
import { useSessions } from '../../store/sessions';
import { useSettings } from '../../store/settings';
import { pushToast } from '../../store/ui';
import { activeTab, activeWorkspace, isTerminalsOnly, type Workspace } from '../../store/workspace';
import { openFolderAsWorkspace } from '../../workbench/actions';
import { revealInExplorer } from '../../workbench/fileEvents';
import { tildify } from '../../workbench/paths';
import { showRightSidebar } from '../../workbench/sidebars';
import { findPane } from '@shared/layout';
import { registerExplorerFind } from '../../workbench/find';
import { reportError } from '../../workbench/report';
import { collapseAll, expand, refreshAll } from './model';
import { later } from './actions';
import { userMessage } from '../../workbench/errors';
import { currentRows } from './rows';
import { select, setEditing, treeOf, viewOf, type WorkspaceTree } from './store';
import { activeTerminalOf, syncTerminalFolder } from './terminalFolder';

const copyPaths = later((ops) => ops.copyPaths);
const copyToClipboard = later((ops) => ops.copyToClipboard);
const deletePaths = later((ops) => ops.deletePaths);
const openDefault = later((ops) => ops.openDefault);
const openPinned = later((ops) => ops.openPinned);
const openTerminalHere = later((ops) => ops.openTerminalHere);
const paste = later((ops) => ops.paste);
const requestFocus = later((ops) => ops.requestFocus);
const revealInFinder = later((ops) => ops.revealInFinder);
const transfer = later((ops) => ops.transfer);
const undoLast = later((ops) => ops.undoLast);

export interface ActiveExplorer {
  readonly workspace: Workspace;
  readonly tree: WorkspaceTree;
}

export function activeExplorer(): ActiveExplorer | null {
  const workspace = activeWorkspace();
  const tree = workspace ? treeOf(workspace.id) : undefined;
  return workspace && tree ? { workspace, tree } : null;
}

export function entryAt(tree: WorkspaceTree, path: string): ExplorerEntry | undefined {
  return tree.listings.get(dirname(path))?.entries?.find((entry) => entry.path === path);
}

/**
 * The selection of the active explorer in display order (falls back to the cursor). Only paths
 * below that tree's root ever come out of here, whatever the view state holds.
 */
export function selectedPaths(): string[] {
  const active = activeExplorer();
  if (!active) return [];
  const { selection, cursor } = viewOf(active.workspace.id);
  const picked = selection.length === 0 ? (cursor ? [cursor] : []) : selection;
  const order = new Map(currentRows().map((row, index) => [rowKey(row), index]));
  return picked
    .filter((path) => isInside(path, active.tree.root))
    .sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
}

/** Where new items and pastes go: the folder at the cursor, the cursor's folder, or the root. */
export function targetDirectory(active: ActiveExplorer): string {
  const { cursor } = viewOf(active.workspace.id);
  if (cursor === null || !isInside(cursor, active.tree.root)) return active.tree.root;
  const entry = entryAt(active.tree, cursor);
  return entry && isExpandable(entry) ? cursor : dirname(cursor);
}

export function startCreate(type: 'file' | 'directory'): void {
  const workspace = activeWorkspace();
  if (!workspace) return;
  showRightSidebar();
  const active = activeExplorer();
  if (!active) {
    // The explorer mounts with the sidebar; start once its tree exists.
    window.setTimeout(() => {
      if (activeExplorer()) startCreate(type);
    }, 50);
    return;
  }
  const parent = targetDirectory(active);
  if (parent !== active.tree.root) expand(active.workspace.id, parent);
  setEditing(active.workspace.id, { kind: 'new', parent, type });
}

function startRename(): void {
  const active = activeExplorer();
  if (!active) return;
  const cursor = viewOf(active.workspace.id).cursor;
  const path = cursor !== null && isInside(cursor, active.tree.root) ? cursor : selectedPaths()[0];
  if (!path) return;
  setEditing(active.workspace.id, { kind: 'rename', path });
}

function withSelection(fn: (active: ActiveExplorer, paths: string[]) => void): () => void {
  return () => {
    const active = activeExplorer();
    const paths = selectedPaths();
    if (active && paths.length > 0) fn(active, paths);
  };
}

function focusFilter(): void {
  showRightSidebar();
  window.setTimeout(() => {
    document.querySelector<HTMLInputElement>('[data-explorer] .explorer-filter__input')?.focus();
  }, 0);
}

/** Working directory of the active pane's terminal, if any. */
export function activeTerminalCwd(): string | null {
  const location = activeTab();
  if (!location) return null;
  const pane = findPane(location.tab.layout, location.tab.activePaneId);
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  if (item?.type !== 'terminal') return null;
  return useSessions.getState().infos[item.props.sessionId]?.cwd ?? item.props.cwd;
}

/**
 * "Show Terminal Folder in Explorer": the explorer opens and shows the active terminal's folder.
 * A terminal-only workspace's explorer is rooted there (./terminalFolder); a workspace with a
 * folder reveals it — or, when the shell is outside the workspace, says so and offers to open
 * that folder as a workspace of its own (never silently nothing).
 */
async function revealCwd(): Promise<void> {
  const workspace = activeWorkspace();
  if (!workspace) return;
  showRightSidebar();
  if (isTerminalsOnly(workspace)) {
    const folder = await syncTerminalFolder(workspace.id, { force: true });
    // The folder may be kept from an earlier cwd: reveal where the shell is now.
    const cwd = activeTerminalOf(workspace)?.cwd;
    if (folder?.kind === 'ok' && cwd !== undefined && isInside(cwd, folder.root))
      revealInExplorer({ workspaceId: workspace.id, path: cwd });
    return;
  }
  const cwd = activeTerminalCwd();
  const root = fileRootOf(workspace);
  if (cwd === null || root === null) {
    pushToast({ level: 'info', key: 'explorer.revealCwd.noTerminal' });
    return;
  }
  if (isInside(cwd, root)) revealInExplorer({ workspaceId: workspace.id, path: cwd });
  else if (cwd !== root) {
    const folder = normalizePath(cwd);
    pushToast({
      level: 'info',
      key: 'explorer.revealCwd.outside',
      params: { path: tildify(folder, userHome()), workspace: workspace.name },
      // Only a folder of this Mac can become a workspace from here.
      ...(workspace.kind === 'local'
        ? {
            action: {
              key: 'explorer.revealCwd.openAsWorkspace' as const,
              run: () => {
                void openFolderAsWorkspace(folder);
              },
            },
          }
        : {}),
    });
  }
}

function setSetting(key: Parameters<typeof bridge.settings.set>[0], value: unknown): void {
  call(bridge.settings.set(key, value)).catch((error: unknown) => {
    reportError(
      'notices.saveFailed',
      { file: 'settings.json', message: userMessage(error) },
      error,
    );
  });
}

export function registerExplorerCommands(): void {
  registerExplorerFind(focusFilter);
  registerCommandHandlers({
    'explorer.focus': () => {
      showRightSidebar();
      window.setTimeout(() => {
        // No tree to focus (recovered sessions, an SSH workspace not connected): its action.
        const noTree = document.querySelector<HTMLElement>(
          '[data-explorer] .explorer-empty button, [data-explorer] .ssh-gate button',
        );
        if (noTree) noTree.focus();
        else requestFocus();
      }, 0);
    },
    'explorer.newFile': () => {
      startCreate('file');
    },
    'explorer.newFolder': () => {
      startCreate('directory');
    },
    'explorer.open': withSelection((active, paths) => {
      for (const path of paths) {
        const entry = entryAt(active.tree, path);
        if (entry && isExpandable(entry)) expand(active.workspace.id, path);
        else openPinned(path);
      }
    }),
    'explorer.openToSide': withSelection((active, paths) => {
      for (const path of paths) {
        const entry = entryAt(active.tree, path);
        if (!entry || !isExpandable(entry)) openPinned(path, true);
      }
    }),
    'explorer.selectParent': () => {
      const active = activeExplorer();
      if (!active) return;
      const { cursor } = viewOf(active.workspace.id);
      if (cursor === null) return;
      const parent = dirname(cursor);
      if (isInside(parent, active.tree.root)) select(active.workspace.id, [parent], parent);
    },
    'explorer.rename': startRename,
    'explorer.duplicate': withSelection((active, paths) => {
      transfer(active.workspace.id, 'duplicate', paths, active.tree.root);
    }),
    'explorer.delete': withSelection((active, paths) => {
      deletePaths(active.workspace.id, paths);
    }),
    'explorer.cut': withSelection((active, paths) => {
      copyToClipboard(active.workspace.id, paths, 'cut');
    }),
    'explorer.copy': withSelection((active, paths) => {
      copyToClipboard(active.workspace.id, paths, 'copy');
    }),
    'explorer.paste': () => {
      const active = activeExplorer();
      if (active) paste(active.workspace.id, targetDirectory(active));
    },
    'explorer.selectAll': () => {
      const active = activeExplorer();
      if (!active) return;
      const paths = currentRows().flatMap((row) => (row.kind === 'entry' ? [row.entry.path] : []));
      select(active.workspace.id, paths, viewOf(active.workspace.id).cursor ?? paths[0] ?? null);
    },
    'explorer.copyPath': withSelection((active, paths) => {
      copyPaths(active.workspace.id, paths, false);
    }),
    'explorer.copyRelativePath': withSelection((active, paths) => {
      copyPaths(active.workspace.id, paths, true);
    }),
    'explorer.undo': () => {
      const active = activeExplorer();
      if (active) undoLast(active.workspace.id);
    },
    'explorer.revealInFinder': withSelection((active, paths) => {
      if (!active.tree.capabilities.revealInFinder) return;
      for (const path of paths) revealInFinder(path);
    }),
    'explorer.openDefault': withSelection((active, paths) => {
      if (!active.tree.capabilities.openWithDefaultApp) return;
      for (const path of paths) openDefault(active.workspace.id, path);
    }),
    'explorer.openTerminalHere': () => {
      const active = activeExplorer();
      if (active) openTerminalHere(active.workspace.id, targetDirectory(active));
    },
    'explorer.filter': focusFilter,
    'explorer.collapseAll': () => {
      const workspace = activeWorkspace();
      if (workspace) collapseAll(workspace.id);
    },
    'explorer.refresh': () => {
      const workspace = activeWorkspace();
      if (!workspace) return;
      refreshAll(workspace.id);
      void call(bridge.explorer.git(workspace.id)).catch(() => undefined);
    },
    'explorer.toggleHidden': () => {
      setSetting('explorer.showHidden', !useSettings.getState().values['explorer.showHidden']);
    },
    'explorer.revealCwd': () => {
      void revealCwd();
    },
  });
}
