/**
 * Hot-exit backups found at startup (a chunk of its own, loaded only when there are any): the
 * unsaved buffers come back in their workspace, in the item that shows the file or a new one.
 *
 * A backup whose workspace no longer exists (a damaged state.json was moved aside, say) belongs
 * to the workspace that has its folder now; while there is none the user is told, and it comes
 * back as soon as such a folder is opened. Nothing is ever dropped here.
 */
import { isInside } from '@shared/explorer/paths';
import type { PaneItemOf } from '@shared/items';
import { allItems, createLayout } from '@shared/layout';
import type { DocumentBackup } from '@shared/ipc/services/documents';
import { isFileWorkspace } from '@shared/state/schema';
import { runCommand } from '../../commands/registry';
import { dismissToast, pushToast } from '../../store/ui';
import {
  addItemToPane,
  addTab,
  newId,
  selectWorkspace,
  useWorkspaces,
  type Workspace,
} from '../../store/workspace';
import { logWarning } from '../../workbench/report';
import { filePathOf } from './runtime';
import { hostFacts, registerBackups } from './store';

const TOAST_ID = 'orphaned-backups';

const workspaceOf = (id: string): Workspace | undefined =>
  useWorkspaces.getState().workspaces.find((workspace) => workspace.id === id);

/** Makes the documents dirty and shows each one that no item shows any more. */
function restore(backups: readonly DocumentBackup[]): void {
  if (backups.length === 0) return;
  registerBackups(backups);
  for (const backup of backups) {
    const workspace = workspaceOf(backup.workspaceId);
    const shown = workspace?.tabs.some((tab) =>
      allItems(tab.layout).some((item) => filePathOf(item) === backup.path),
    );
    if (shown) continue;
    const tab = workspace?.tabs.find((candidate) => candidate.id === workspace.activeTabId);
    const item: PaneItemOf<'editor'> = {
      id: newId(),
      type: 'editor',
      props: { path: backup.path, preview: false },
    };
    if (tab) {
      addItemToPane(tab.id, tab.activePaneId, item);
      continue;
    }
    // Its last tab was closed: a new one, without leaving the workspace the user is in.
    const { activeWorkspaceId } = useWorkspaces.getState();
    const paneId = newId();
    addTab(backup.workspaceId, {
      id: newId(),
      layout: createLayout(paneId, item),
      activePaneId: paneId,
    });
    if (activeWorkspaceId !== null) selectWorkspace(activeWorkspaceId);
  }
  pushToast({ level: 'info', key: 'editor.restoredBackups', params: { count: backups.length } });
}

/** The workspace on the backup's host whose folder contains its file (the innermost one). */
async function newHomeOf(backup: DocumentBackup): Promise<Workspace | undefined> {
  const candidates = useWorkspaces
    .getState()
    .workspaces.filter(isFileWorkspace)
    .filter(({ root }) => isInside(backup.path, root))
    .sort((a, b) => b.root.length - a.root.length);
  for (const workspace of candidates) {
    const { hostId } = await hostFacts(workspace.id);
    if (backup.key === `${hostId}:${backup.path}`) return workspace;
  }
  return undefined;
}

export async function restoreBackups(backups: readonly DocumentBackup[]): Promise<void> {
  restore(backups.filter((backup) => workspaceOf(backup.workspaceId)));
  let homeless = backups.filter((backup) => !workspaceOf(backup.workspaceId));
  const settle = async (): Promise<void> => {
    const waiting = homeless;
    homeless = [];
    const found: DocumentBackup[] = [];
    for (const backup of waiting) {
      const home = await newHomeOf(backup).catch(() => undefined);
      if (home) found.push({ ...backup, workspaceId: home.id });
      else homeless.push(backup);
    }
    restore(found);
  };
  await settle();
  const first = homeless[0];
  if (!first) return;
  for (const { path } of homeless)
    logWarning(`keeping editor backup of ${path}: its workspace no longer exists`);
  pushToast({
    id: TOAST_ID,
    level: 'warning',
    sticky: true,
    key: 'editor.orphanedBackups',
    params: { count: homeless.length, path: first.path },
    action: {
      key: 'commands.workspace.openFolder',
      run: () => {
        runCommand('workspace.openFolder');
      },
    },
  });
  let settling = Promise.resolve();
  const unsubscribe = useWorkspaces.subscribe((state, previous) => {
    if (state.workspaces === previous.workspaces) return;
    settling = settling.then(async () => {
      if (homeless.length === 0) return;
      await settle();
      if (homeless.length > 0) return;
      unsubscribe();
      dismissToast(TOAST_ID);
    });
  });
}
