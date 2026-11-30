/** User actions for SSH workspaces (dialog, sidebar menu, explorer gate, status bar). */
import { allItems } from '@shared/layout';
import { capabilitiesFor } from '@shared/host/capabilities';
import { broadRemoteRoot } from '@shared/state/broadRoots';
import type { ContextMenuItem } from '@shared/ipc/services/menus';
import { t } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSessions } from '../../store/sessions';
import {
  createSshWorkspace,
  flushState,
  selectTab,
  selectWorkspace,
  setSshTmux,
  useWorkspaces,
  type Workspace,
} from '../../store/workspace';
import { newTab } from '../../workbench/actions';
import { basename } from '../../workbench/paths';
import { reportError } from '../../workbench/report';
import { connectionOf, openAddSshDialog, setConnectionStatus } from './store';
import { userMessage } from '../../workbench/errors';

/**
 * Adds (or focuses) the workspace for a remote folder; its first terminal starts right away.
 * The remote `/` needs a confirmation first (state/broadRoots.ts). False when the user declined.
 * `home` is given when connected: the folder is then resolved on the host (a link to `/` is `/`,
 * and the same folder under another name focuses its workspace); without a connection only the
 * spelling can be checked.
 */
export async function addSshWorkspace(
  target: string,
  typed: string,
  home: string | null,
): Promise<boolean> {
  const resolved =
    home === null
      ? { path: typed, broad: broadRemoteRoot(typed) }
      : await call(bridge.ssh.resolveFolder(target, typed));
  const root = resolved.path;
  const existing = useWorkspaces
    .getState()
    .workspaces.find((w) => w.kind === 'ssh' && w.sshHost === target && w.root === root);
  if (existing) {
    selectWorkspace(existing.id);
    return true;
  }
  const reason = resolved.broad;
  if (
    reason !== null &&
    !(await call(bridge.dialogs.confirm({ kind: 'broadRoot', path: root, reason, host: target })))
  )
    return false;
  createSshWorkspace(target, root, root === home || root === '/' ? target : basename(root));
  // Main resolves the workspace's host from state.json when the terminal starts.
  flushState();
  return true;
}

function runningTerminalTab(workspace: Workspace): string | null {
  const infos = useSessions.getState().infos;
  for (const tab of workspace.tabs) {
    for (const item of allItems(tab.layout)) {
      if (item.type === 'terminal' && infos[item.props.sessionId]?.status === 'running')
        return tab.id;
    }
  }
  return null;
}

/**
 * Connects a workspace's host: silently when keys/agent suffice, else through a terminal where
 * ssh asks for whatever it needs (the explorer continues by itself once the master is up).
 */
export async function connectWorkspace(workspace: Workspace): Promise<void> {
  const target = workspace.sshHost;
  if (target === undefined) return;
  try {
    const status = await call(bridge.ssh.connect(target));
    setConnectionStatus(status);
    if (status.state === 'connected' || status.problem === 'host-key-changed') return;
    signInInTerminal(workspace);
  } catch (error) {
    reportError('notices.openFailed', { target, message: userMessage(error) }, error);
  }
}

/** Shows a terminal of the workspace (an existing running one, else a new tab) to sign in. */
export function signInInTerminal(workspace: Workspace): void {
  const tabId = runningTerminalTab(workspace);
  if (tabId !== null) selectTab(tabId);
  else newTab(workspace.id);
}

export async function disconnectWorkspace(workspace: Workspace): Promise<void> {
  const target = workspace.sshHost;
  if (target === undefined) return;
  try {
    const sharing = useWorkspaces
      .getState()
      .workspaces.filter((w) => w.kind === 'ssh' && w.sshHost === target);
    if (
      sharing.some((w) => runningTerminalTab(w) !== null) &&
      !(await call(bridge.dialogs.confirm({ kind: 'disconnectSsh', host: target })))
    )
      return;
    await call(bridge.ssh.disconnect(target));
  } catch (error) {
    reportError('notices.openFailed', { target, message: userMessage(error) }, error);
  }
}

// ------------------------------------------------------------------------------------------
// Menus
// ------------------------------------------------------------------------------------------

/** "+" in the sidebar: local folder or SSH host. */
export async function showAddWorkspaceMenu(openFolder: () => void): Promise<void> {
  const choice = await call(
    bridge.menus.popup([
      { id: 'folder', label: t('ssh.menu.openFolder') },
      { id: 'ssh', label: t('ssh.menu.connectHost') },
    ]),
  );
  if (choice === 'folder') openFolder();
  else if (choice === 'ssh') openAddSshDialog();
}

/** Extra workspace context-menu items for SSH workspaces (empty for local ones). */
export async function sshWorkspaceMenuItems(workspace: Workspace): Promise<ContextMenuItem[]> {
  const target = workspace.sshHost;
  if (workspace.kind !== 'ssh' || target === undefined) return [];
  const connected = connectionOf(target).state === 'connected';
  const tmux = connected ? await call(bridge.ssh.tmuxAvailable(target)).catch(() => false) : false;
  return [
    connected
      ? { id: 'ssh:disconnect', label: t('ssh.menu.disconnect') }
      : { id: 'ssh:connect', label: t('ssh.menu.connect') },
    // Offered only when tmux exists on the host (SPEC §7).
    ...(tmux || workspace.sshTmux === true
      ? [
          {
            id: 'ssh:tmux',
            label: t('ssh.menu.tmux'),
            type: 'checkbox' as const,
            checked: workspace.sshTmux === true,
          },
        ]
      : []),
    { type: 'separator' as const },
  ];
}

/** Handles a choice from {@link sshWorkspaceMenuItems}; false when it was not an SSH item. */
export function handleSshMenuChoice(workspace: Workspace, choice: string): boolean {
  if (choice === 'ssh:connect') void connectWorkspace(workspace);
  else if (choice === 'ssh:disconnect') void disconnectWorkspace(workspace);
  else if (choice === 'ssh:tmux') setSshTmux(workspace.id, workspace.sshTmux !== true);
  else return false;
  return true;
}

/** Whether the workspace's host supports an action (unsupported actions are hidden). */
export function workspaceCan(
  workspace: Workspace,
  capability: keyof ReturnType<typeof capabilitiesFor>,
): boolean {
  return capabilitiesFor(workspace.kind)[capability];
}
