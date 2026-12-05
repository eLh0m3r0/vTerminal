/**
 * Files dropped on a pane (from the explorer or from Finder):
 * - centre of a terminal → the shell-escaped paths are typed at the prompt;
 * - centre of another pane → files open in that pane, folders as terminals there;
 * - an edge → the pane splits and the files (or a terminal for a folder) open in the new pane.
 * (Local files dragged onto an SSH workspace's panes never get here: PaneView shows the SSH
 * hint instead — upload through the explorer.)
 * A terminal-only workspace (recovered sessions) keeps the terminals; files open where
 * `openItem` puts them (the workspace with a folder used last).
 */
import type { PaneItem } from '@shared/items';
import { findPane } from '@shared/layout';
import { shellEscapeAll, shellFlavor } from '@shared/explorer/shellEscape';
import { isExpandable } from '@shared/explorer/tree';
import { dirname } from '@shared/explorer/paths';
import { bridge, call } from '../../ipc';
import { useSessions } from '../../store/sessions';
import {
  addItemToPane,
  findTab,
  focusPane,
  isTerminalsOnly,
  newId,
  newTerminalItem,
  splitWith,
} from '../../store/workspace';
import { openItem } from '../../workbench/open';
import { logWarning } from '../../workbench/report';
import type { FileDrop } from '../panes/dnd';
import { findController } from '../terminal/registry';
import { treeOf } from './store';
import { withFileAccess } from './terminalFolder';

async function isDirectory(
  workspaceId: string,
  path: string,
  fromExplorer: boolean,
): Promise<boolean> {
  if (fromExplorer) {
    const entry = treeOf(workspaceId)
      ?.listings.get(dirname(path))
      ?.entries?.find((candidate) => candidate.path === path);
    if (entry) return isExpandable(entry);
  }
  try {
    return (await call(bridge.workspaces.inspectFolder(path)))?.isDirectory ?? false;
  } catch {
    return false;
  }
}

export async function handleFileDrop(drop: FileDrop): Promise<void> {
  const location = findTab(drop.tabId);
  if (!location || drop.paths.length === 0) return;
  const { workspace } = location;
  const pane = findPane(location.tab.layout, drop.paneId);
  const active = pane?.items.find((item) => item.id === pane.activeItemId);
  if (drop.zone === 'center' && active?.type === 'terminal') {
    const controller = findController(active.props.sessionId);
    if (!controller) return;
    const shell = useSessions.getState().infos[active.props.sessionId]?.file ?? '';
    controller.paste(shellEscapeAll(drop.paths, shellFlavor(shell)));
    focusPane(drop.tabId, drop.paneId);
    controller.focus();
    return;
  }
  const items: PaneItem[] = [];
  const elsewhere: PaneItem[] = [];
  for (const path of drop.paths) {
    if (await isDirectory(workspace.id, path, drop.source !== null))
      items.push(newTerminalItem(path));
    else
      (isTerminalsOnly(workspace) ? elsewhere : items).push({
        id: newId(),
        type: 'editor',
        props: { path, preview: false },
      });
  }
  // Files of a terminal-only workspace's explorer need a grant there (./terminalFolder).
  if (elsewhere.length > 0)
    withFileAccess(
      workspace.id,
      elsewhere.flatMap((item) => (item.type === 'editor' ? [item.props.path] : [])),
      () => {
        for (const item of elsewhere) openItem(item);
      },
      (error) => {
        logWarning('opening dropped files failed', error);
      },
    );
  const [first, ...rest] = items;
  if (!first) return;
  let paneId = drop.paneId;
  if (drop.zone === 'center') addItemToPane(drop.tabId, paneId, first);
  else paneId = splitWith(drop.tabId, paneId, drop.zone, first);
  for (const item of rest) addItemToPane(drop.tabId, paneId, item);
  focusPane(drop.tabId, paneId);
}

export function onFileDrop(drop: FileDrop): void {
  handleFileDrop(drop).catch((error: unknown) => {
    logWarning('handling a file drop failed', error);
  });
}
