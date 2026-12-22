/**
 * Explorer startup: persisted expansion, main → renderer events, commands, the pane file-drop
 * handler, drag cleanup, "follow terminal folder" and git refreshes on window focus. Called
 * once from main.tsx.
 */
import { isInside, isSameOrInside } from '@shared/explorer/paths';
import { bridge, call } from '../../ipc';
import { useSessions } from '../../store/sessions';
import { useSettings } from '../../store/settings';
import { useWorkspaces } from '../../store/workspace';
import { onRevealInExplorer } from '../../workbench/fileEvents';
import { logWarning } from '../../workbench/report';
import { setFileDropHandler } from '../panes/dnd';
import { connectionOf, useSsh } from '../ssh/store';
import { activeTerminalCwd, registerExplorerCommands } from './commands';
import { installDragCleanup } from './dnd';
import {
  applyChanges,
  installPersistence,
  loadDir,
  refreshAll,
  reveal,
  wantedDates,
} from './model';
import { later } from './actions';
import { onFileDrop } from './paneDrop';
import {
  pruneViews,
  select,
  setCwd,
  setExpanded,
  setGit,
  setJob,
  setPersisted,
  setRootStatus,
  treeOf,
  useExplorer,
} from './store';
import { pruneTerminalFolders } from './terminalFolder';

const pruneUndo = later((operations) => operations.pruneUndo);

const GIT_FOCUS_THROTTLE_MS = 2000;
/** `performance.now()` of the last refresh (monotonic: immune to clock changes). */
let lastGitRefresh = Number.NEGATIVE_INFINITY;

/**
 * Git status of every local workspace and every connected SSH workspace (branch + dirty for the
 * sidebar, decorations for the tree). Disconnected SSH workspaces are left alone: no command may
 * open a connection behind the user's back.
 */
export function refreshGitAll(): void {
  lastGitRefresh = performance.now();
  for (const workspace of useWorkspaces.getState().workspaces) {
    if (
      workspace.kind === 'ssh' &&
      (workspace.sshHost === undefined || connectionOf(workspace.sshHost).state !== 'connected')
    )
      continue;
    call(bridge.explorer.git(workspace.id))
      .then((snapshot) => {
        setGit(workspace.id, snapshot);
      })
      .catch((error: unknown) => {
        logWarning(`git status of ${workspace.root} failed`, error);
      });
  }
}

function installFollowCwd(): void {
  let last: string | null = null;
  const update = (): void => {
    const workspace = useWorkspaces
      .getState()
      .workspaces.find((w) => w.id === useWorkspaces.getState().activeWorkspaceId);
    const tree = workspace ? treeOf(workspace.id) : undefined;
    const enabled = useSettings.getState().values['explorer.followTerminalCwd'];
    const cwd = activeTerminalCwd();
    const inside = tree !== undefined && cwd !== null && isSameOrInside(cwd, tree.root);
    setCwd(enabled && inside ? cwd : null);
    if (!enabled || !inside || !workspace || cwd === last) return;
    last = cwd;
    if (isInside(cwd, tree.root)) void reveal(workspace.id, cwd);
  };
  useSessions.subscribe((state, previous) => {
    if (state.infos !== previous.infos) update();
  });
  useWorkspaces.subscribe((state, previous) => {
    if (
      state.workspaces !== previous.workspaces ||
      state.activeWorkspaceId !== previous.activeWorkspaceId
    )
      update();
  });
  useExplorer.subscribe((state, previous) => {
    if (
      state.trees !== previous.trees &&
      Object.keys(state.trees).length !== Object.keys(previous.trees).length
    )
      update();
  });
  useSettings.subscribe((state, previous) => {
    if (
      state.values['explorer.followTerminalCwd'] !== previous.values['explorer.followTerminalCwd']
    ) {
      last = null;
      update();
    }
  });
}

/**
 * Restores persisted expansion. Runs after startup without blocking it: trees opened in the
 * meantime get their saved folders merged in and loaded.
 */
async function restoreState(): Promise<void> {
  try {
    const saved = await call(bridge.explorer.loadState());
    const current = useExplorer.getState().persisted.workspaces;
    setPersisted({ workspaces: { ...saved.workspaces, ...current } });
    for (const [workspaceId, tree] of Object.entries(useExplorer.getState().trees)) {
      const folders = (saved.workspaces[workspaceId]?.expanded ?? []).filter(
        (path) => isInside(path, tree.root) && !tree.expanded.has(path),
      );
      if (folders.length === 0) continue;
      setExpanded(workspaceId, new Set([...tree.expanded, ...folders]));
      for (const folder of folders) void loadDir(workspaceId, folder);
    }
  } catch (error) {
    logWarning('explorer state unavailable', error);
  }
  installPersistence();
}

const REVEAL_WAIT_MS = 10_000;

/** The tree of a workspace once it exists (the sidebar may just have been opened). */
function whenTree(workspaceId: string): Promise<boolean> {
  if (treeOf(workspaceId)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const stop = (found: boolean): void => {
      window.clearTimeout(timer);
      unsubscribe();
      resolve(found);
    };
    const unsubscribe = useExplorer.subscribe((state) => {
      if (state.trees[workspaceId]) stop(true);
    });
    // The explorer may never appear (window too narrow): give up instead of waiting forever.
    const timer = window.setTimeout(() => {
      stop(false);
    }, REVEAL_WAIT_MS);
  });
}

/** "Reveal in Explorer" from editors, quick open, terminal links: open the folders, select it. */
function installRevealRequests(): void {
  onRevealInExplorer(({ workspaceId, path }) => {
    void whenTree(workspaceId).then(async (found) => {
      const tree = treeOf(workspaceId);
      if (!found || !tree || !isInside(path, tree.root)) return;
      await reveal(workspaceId, path);
      select(workspaceId, [path], path);
    });
  });
}

/** Synchronous so it never delays the app's own startup (events registered after it). */
export function installExplorer(): void {
  registerExplorerCommands();
  setFileDropHandler(onFileDrop);
  installDragCleanup();
  void restoreState();

  bridge.explorer.on('changed', (workspaceId, paths) => {
    applyChanges(workspaceId, paths);
  });
  bridge.explorer.on('root', (workspaceId, status) => {
    setRootStatus(workspaceId, status);
    if (status.kind === 'ok') refreshAll(workspaceId);
  });
  bridge.explorer.on('git', setGit);
  bridge.explorer.on('progress', (progress) => {
    setJob(progress);
  });

  installFollowCwd();
  installRevealRequests();
  // A closed workspace takes its selection, filter and undo history with it.
  useWorkspaces.subscribe((state, previous) => {
    if (state.workspaces === previous.workspaces) return;
    const ids = new Set(state.workspaces.map((workspace) => workspace.id));
    pruneViews(ids);
    pruneUndo(ids);
    pruneTerminalFolders(ids);
  });
  // Listings carry only the date their sort order needs: re-read when another one is needed.
  useSettings.subscribe((state, previous) => {
    const sort = state.values['explorer.sort'];
    const before = previous.values['explorer.sort'];
    if (sort === before) return;
    for (const [workspaceId, tree] of Object.entries(useExplorer.getState().trees)) {
      const dates = wantedDates(tree, sort);
      if (dates !== 'none' && dates !== wantedDates(tree, before)) refreshAll(workspaceId);
    }
  });
  window.addEventListener('focus', () => {
    // Trees without a watcher (SSH) are re-read when the user comes back to the window.
    for (const [workspaceId, tree] of Object.entries(useExplorer.getState().trees)) {
      if (!tree.capabilities.watch) refreshAll(workspaceId);
    }
    const since = performance.now() - lastGitRefresh;
    if (!(since >= 0 && since <= GIT_FOCUS_THROTTLE_MS)) refreshGitAll();
  });
  // An SSH workspace that just connected gets its git status (sidebar badge, decorations).
  useSsh.subscribe((state, previous) => {
    for (const [target, status] of Object.entries(state.statuses)) {
      if (status.state !== 'connected' || previous.statuses[target]?.state === 'connected')
        continue;
      for (const workspace of useWorkspaces.getState().workspaces) {
        if (workspace.sshHost !== target) continue;
        call(bridge.explorer.git(workspace.id))
          .then((snapshot) => {
            setGit(workspace.id, snapshot);
          })
          .catch((error: unknown) => {
            logWarning(`git status of ${workspace.root} failed`, error);
          });
      }
    }
  });
  refreshGitAll();
}
