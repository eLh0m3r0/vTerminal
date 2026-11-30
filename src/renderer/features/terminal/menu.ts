/**
 * "Open Selection as Path" (terminal context menu, UX review 2 B8): a selected
 * `src/app.ts:12` (relative to the terminal's cwd, or `~/…`, or absolute) opens in an editor.
 */
import type { PaneItemOf } from '@shared/items';
import { findPane } from '@shared/layout';
import { userHome } from '../../app/appInfo';
import { registerCommandHandlers } from '../../commands/registry';
import { bridge, call } from '../../ipc';
import { userMessage } from '../../workbench/errors';
import { useSessions } from '../../store/sessions';
import { pushToast } from '../../store/ui';
import { activeTab } from '../../store/workspace';
import { openFile } from '../../workbench/open';
import { reportError } from '../../workbench/report';
import type { TerminalController } from './controller';
import { resolveCandidatePath, selectionPath } from './pathLinks';
import { findController } from './registry';

function activeTerminalItem(): {
  readonly item: PaneItemOf<'terminal'>;
  readonly workspaceId: string;
  readonly controller: TerminalController;
} | null {
  const location = activeTab();
  const pane = location ? findPane(location.tab.layout, location.tab.activePaneId) : null;
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  if (!location || item?.type !== 'terminal') return null;
  const controller = findController(item.props.sessionId);
  return controller ? { item, workspaceId: location.workspace.id, controller } : null;
}

async function openSelection(): Promise<void> {
  const active = activeTerminalItem();
  const candidate = active ? selectionPath(active.controller.selection) : null;
  if (!active || !candidate) return;
  const cwd =
    useSessions.getState().infos[active.item.props.sessionId]?.cwd ?? active.item.props.cwd;
  const path = resolveCandidatePath(candidate.path, cwd, userHome());
  // The same main-confirmed link as ⌘-click: an existing regular file (granted even when it
  // lies outside the workspace root); anything else is reported, never opened.
  let isFile: boolean;
  try {
    isFile = await call(bridge.documents.openLink(active.workspaceId, path));
  } catch (error) {
    reportError('notices.openFailed', { target: path, message: userMessage(error) }, error);
    return;
  }
  if (!isFile) {
    pushToast({ level: 'warning', key: 'terminal.pathMissing', params: { path } });
    return;
  }
  openFile({
    path,
    ...(candidate.line !== undefined ? { line: candidate.line } : {}),
    ...(candidate.column !== undefined ? { column: candidate.column } : {}),
  });
}

export function installTerminalMenu(): void {
  registerCommandHandlers({ 'terminal.openSelection': openSelection });
}
