/**
 * Loose terminals (owner feedback 1): File › New Terminal opens a shell at once, without a
 * workspace, in the folder chosen in Settings › Terminal (home, the active workspace's folder or
 * a custom folder). They live in the built-in terminals group (a root-less workspace of kind
 * `terminals`), listed apart from the project workspaces. "Open This Folder as a Workspace"
 * turns a loose terminal's folder into a workspace and moves the tab there.
 */
import { allItems, findPane } from '@shared/layout';
import { userHome } from '../app/appInfo';
import { registerCommandHandlers } from '../commands/registry';
import { t } from '../i18n';
import { bridge, call } from '../ipc';
import { useSessions } from '../store/sessions';
import { useSettings } from '../store/settings';
import { pushToast } from '../store/ui';
import {
  activeTab,
  activeWorkspace,
  addLooseTerminal,
  findTab,
  flushState,
  moveTab,
  selectTab,
  useWorkspaces,
} from '../store/workspace';
import { openFolderAsWorkspace } from './actions';
import { focusActivePane } from './focus';
import { looseTerminalFolder } from './looseFolder';

export { looseTerminalFolder };

export async function newLooseTerminal(): Promise<void> {
  const { values } = useSettings.getState();
  const home = userHome();
  let folder = looseTerminalFolder(
    values['terminal.newTerminalFolder'],
    values['terminal.newTerminalCustomFolder'],
    activeWorkspace(),
    home,
  );
  if (folder !== home) {
    // A custom folder that went away: home, and say so (the shell would not start there).
    const inspected = await call(bridge.workspaces.inspectFolder(folder)).catch(() => null);
    if (!inspected?.isDirectory) {
      pushToast({
        level: 'warning',
        key: 'workspaces.terminals.folderMissing',
        params: { path: folder },
      });
      folder = home;
    }
  }
  addLooseTerminal(folder, t('workspaces.terminals.title'));
  flushState();
  window.requestAnimationFrame(focusActivePane);
}

/** The folder a loose terminal is in now (its shell's cwd), for "Open as a Workspace". */
export function looseTerminalCwd(tabId: string): string | null {
  const location = findTab(tabId);
  if (location?.workspace.kind !== 'terminals') return null;
  // The terminal of the tab's active pane, else its first one.
  const active = findPane(location.tab.layout, location.tab.activePaneId);
  const item =
    active?.items.find(
      (candidate) => candidate.id === active.activeItemId && candidate.type === 'terminal',
    ) ?? allItems(location.tab.layout).find((candidate) => candidate.type === 'terminal');
  if (item?.type !== 'terminal') return null;
  return useSessions.getState().infos[item.props.sessionId]?.cwd ?? item.props.cwd;
}

/** Creates (or focuses) the workspace of the loose terminal's folder and moves the tab there. */
export async function adoptLooseTerminal(tabId: string): Promise<void> {
  const cwd = looseTerminalCwd(tabId);
  if (cwd === null) return;
  const workspaceId = await openFolderAsWorkspace(cwd, { withTerminal: false });
  if (workspaceId === null) return;
  const target = useWorkspaces.getState().workspaces.find((w) => w.id === workspaceId);
  if (!target) return;
  moveTab(tabId, workspaceId, target.tabs.length);
  selectTab(tabId);
  flushState();
}

export function installLooseTerminals(): void {
  registerCommandHandlers({
    'terminal.newLoose': newLooseTerminal,
    'terminal.openFolderAsWorkspace': async () => {
      const location = activeTab();
      if (location?.workspace.kind === 'terminals') await adoptLooseTerminal(location.tab.id);
    },
  });
}
