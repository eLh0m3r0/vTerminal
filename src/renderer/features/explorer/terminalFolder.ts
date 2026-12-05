/**
 * The explorer of a terminal-only workspace (loose terminals, recovered sessions) shows the folder
 * of its active terminal (SPEC §3.4, plan in ./terminalFolderPlan). Main makes that folder the
 * workspace's file-access folder only after checking that the terminal's shell really is there
 * (`workspaces.browseTerminalFolder`); an over-broad one (home, the disk) waits for the user's
 * "Show Its Files". Files opened from it go to a workspace with a folder, as terminal path links
 * do: main grants each file first (`documents.openLink`).
 */
import { create } from 'zustand';
import { normalizePath } from '@shared/explorer/paths';
import { allItems, findPane } from '@shared/layout';
import type { Workspace } from '@shared/state/schema';
import { bridge, call } from '../../ipc';
import { useSessions } from '../../store/sessions';
import { flushState, isTerminalsOnly, useWorkspaces } from '../../store/workspace';
import { userMessage } from '../../workbench/errors';
import { terminalFolderStep, type TerminalFolder, type TerminalTarget } from './terminalFolderPlan';

export type { TerminalFolder, TerminalTarget };

export const useTerminalFolders = create<{
  readonly folders: Readonly<Record<string, TerminalFolder>>;
}>(() => ({ folders: {} }));

/** Over-broad folders the user chose to show (this run). */
const chosenBroad = new Set<string>();
/** The request whose answer counts, per workspace (older answers are dropped). */
const requests = new Map<string, { key: string; promise: Promise<TerminalFolder> }>();

export function terminalFolderOf(workspaceId: string): TerminalFolder | undefined {
  return useTerminalFolders.getState().folders[workspaceId];
}

function setFolder(workspaceId: string, folder: TerminalFolder): void {
  useTerminalFolders.setState((state) => ({
    folders: { ...state.folders, [workspaceId]: folder },
  }));
}

/** Closed workspaces take their terminal folder with them. */
export function pruneTerminalFolders(workspaceIds: ReadonlySet<string>): void {
  const { folders } = useTerminalFolders.getState();
  if (Object.keys(folders).every((id) => workspaceIds.has(id))) return;
  useTerminalFolders.setState({
    folders: Object.fromEntries(Object.entries(folders).filter(([id]) => workspaceIds.has(id))),
  });
}

/** The terminal a terminal-only workspace's explorer follows: the active pane's, else the tab's first. */
export function activeTerminalOf(workspace: Workspace): TerminalTarget | null {
  const tab = workspace.tabs.find((candidate) => candidate.id === workspace.activeTabId);
  if (!tab) return null;
  const pane = findPane(tab.layout, tab.activePaneId);
  const item =
    pane?.items.find(
      (candidate) => candidate.id === pane.activeItemId && candidate.type === 'terminal',
    ) ?? allItems(tab.layout).find((candidate) => candidate.type === 'terminal');
  if (item?.type !== 'terminal') return null;
  const cwd = useSessions.getState().infos[item.props.sessionId]?.cwd ?? item.props.cwd;
  return cwd.startsWith('/') ? { sessionId: item.props.sessionId, cwd: normalizePath(cwd) } : null;
}

/** A key that changes whenever the followed terminal or its folder does (for effects). */
export function activeTerminalKey(workspace: Workspace): string | null {
  const target = activeTerminalOf(workspace);
  return target ? `${target.sessionId}\0${target.cwd}` : null;
}

async function request(workspaceId: string, target: TerminalTarget): Promise<TerminalFolder> {
  try {
    // Main checks against the workspace it knows: it must know this one already.
    flushState();
    const result = await call(
      bridge.workspaces.browseTerminalFolder(
        workspaceId,
        target.sessionId,
        target.cwd,
        chosenBroad.has(target.cwd),
      ),
    );
    if (result.kind === 'ok') return { kind: 'ok', target, root: result.root };
    if (result.kind === 'broad') return { kind: 'broad', target, reason: result.reason };
    if (result.reason === 'remote') return { kind: 'remote' };
    return { kind: 'unavailable', target, reason: result.reason };
  } catch (error) {
    return { kind: 'unavailable', target, reason: 'error', message: userMessage(error) };
  }
}

/**
 * Brings a terminal-only workspace's explorer folder up to date with its active terminal and
 * resolves with what it shows now (null: not a terminal-only workspace). `force` asks again for
 * a folder refused before; `allowBroad` is the user's choice to show an over-broad one.
 */
export function syncTerminalFolder(
  workspaceId: string,
  options: { readonly force?: boolean; readonly allowBroad?: boolean } = {},
): Promise<TerminalFolder | null> {
  const workspace = useWorkspaces.getState().workspaces.find((w) => w.id === workspaceId);
  if (!workspace || !isTerminalsOnly(workspace)) return Promise.resolve(null);
  if (workspace.sshHost !== undefined) {
    if (terminalFolderOf(workspaceId)?.kind !== 'remote')
      setFolder(workspaceId, { kind: 'remote' });
    return Promise.resolve({ kind: 'remote' });
  }
  const target = activeTerminalOf(workspace);
  if (options.allowBroad && target) chosenBroad.add(target.cwd);
  const current = terminalFolderOf(workspaceId);
  const step = terminalFolderStep(current, target, options.force ?? false);
  if (step === 'keep' && current) return Promise.resolve(current);
  if (step !== 'request' || target === null) {
    requests.delete(workspaceId);
    const none: TerminalFolder = { kind: 'none' };
    if (current?.kind !== 'none') setFolder(workspaceId, none);
    return Promise.resolve(none);
  }
  const key = `${target.sessionId}\0${target.cwd}\0${String(chosenBroad.has(target.cwd))}`;
  const running = requests.get(workspaceId);
  if (running?.key === key) return running.promise;
  // A tree already shown stays until the new folder is known (no flash of an empty sidebar).
  if (current?.kind !== 'ok') setFolder(workspaceId, { kind: 'pending', target });
  const promise = request(workspaceId, target).then((folder) => {
    if (requests.get(workspaceId)?.promise !== promise)
      return terminalFolderOf(workspaceId) ?? folder;
    requests.delete(workspaceId);
    setFolder(workspaceId, folder);
    return folder;
  });
  requests.set(workspaceId, { key, promise });
  return promise;
}

/**
 * Files of a terminal-only workspace's explorer open in a workspace with a folder, which may
 * read them only with a grant: main gives one per existing regular file, as for a ⌘-clicked
 * terminal path. `open` runs once every path is granted (at once for other workspaces).
 */
export function withFileAccess(
  workspaceId: string,
  paths: readonly string[],
  open: () => void,
  onError: (error: unknown) => void,
): void {
  const workspace = useWorkspaces.getState().workspaces.find((w) => w.id === workspaceId);
  if (!workspace || !isTerminalsOnly(workspace)) {
    open();
    return;
  }
  Promise.all(paths.map((path) => call(bridge.documents.openLink(workspaceId, path))))
    .then((files) => {
      if (files.every(Boolean)) open();
    })
    .catch(onError);
}
