/**
 * The explorer's row/background context menu (part of the explorer's lazy chunk).
 */
import type { ContextMenuItem } from '@shared/ipc/services/menus';
import { toAccelerator } from '@shared/commands/keybinding';
import type { MessageKey } from '@shared/i18n';
import { isExpandable } from '@shared/explorer/tree';
import { keybindingFor } from '../../commands/registry';
import { bridge, call } from '../../ipc';
import { t } from '../../i18n';
import { openDiff, openFile } from '../../workbench/open';
import { fileKind } from '@shared/documents/files';
import { entryAt, selectedPaths, targetDirectory, type ActiveExplorer } from './commands';
import { expand } from './model';
import {
  copyPaths,
  copyToClipboard,
  deletePaths,
  download,
  openDefault,
  openingFiles,
  openPinned,
  openTerminalHere,
  paste,
  revealInFinder,
  transfer,
} from './operations';
import { setEditing, useExplorer } from './store';

function item(id: string, key: MessageKey, commandId?: string): ContextMenuItem {
  const binding = commandId ? keybindingFor(commandId) : undefined;
  return {
    id,
    label: t(key),
    ...(binding ? { accelerator: toAccelerator(binding) } : {}),
  };
}

const separator: ContextMenuItem = { type: 'separator' };

/** Shows the context menu for the selection (or the root when `onBackground`). */
export async function showContextMenu(
  active: ActiveExplorer,
  onBackground: boolean,
): Promise<void> {
  const caps = active.tree.capabilities;
  const paths = onBackground ? [] : selectedPaths();
  const single = paths.length === 1 ? paths[0] : undefined;
  const entry = single ? entryAt(active.tree, single) : undefined;
  const folder = entry ? isExpandable(entry) : false;
  const git = useExplorer.getState().git[active.workspace.id];
  const changed = single && git && !folder ? git.snapshot.changes[single] : undefined;
  const files =
    paths.length > 0 &&
    paths.every((path) => {
      const candidate = entryAt(active.tree, path);
      return !candidate || !isExpandable(candidate);
    });
  const items: ContextMenuItem[] = [];
  if (paths.length > 0 && files) {
    items.push(item('open', 'explorer.menu.open', 'explorer.open'));
    items.push(item('openToSide', 'explorer.menu.openToSide', 'explorer.openToSide'));
    if (single && fileKind(single) === 'markdown')
      items.push(item('openPreview', 'explorer.menu.openPreview'));
  }
  if (paths.length > 0 && caps.openWithDefaultApp)
    items.push(item('openDefault', 'explorer.menu.openDefault'));
  if (changed !== undefined && changed !== 'untracked' && changed !== 'added')
    items.push(item('openDiff', 'explorer.menu.openDiff'));
  if (items.length > 0) items.push(separator);
  items.push(item('newFile', 'explorer.menu.newFile', 'explorer.newFile'));
  items.push(item('newFolder', 'explorer.menu.newFolder', 'explorer.newFolder'));
  items.push(separator);
  if (paths.length > 0) {
    items.push(item('cut', 'explorer.menu.cut', 'explorer.cut'));
    items.push(item('copy', 'explorer.menu.copy', 'explorer.copy'));
  }
  items.push(item('paste', 'explorer.menu.paste', 'explorer.paste'));
  if (paths.length > 0) items.push(item('duplicate', 'explorer.menu.duplicate'));
  items.push(separator);
  items.push(item('copyPath', 'explorer.menu.copyPath', 'explorer.copyPath'));
  items.push(
    item('copyRelativePath', 'explorer.menu.copyRelativePath', 'explorer.copyRelativePath'),
  );
  if (paths.length > 0) {
    items.push(separator);
    if (single) items.push(item('rename', 'explorer.menu.rename', 'explorer.rename'));
    items.push(
      !caps.trash
        ? item('delete', 'explorer.menu.delete', 'explorer.delete')
        : item('delete', 'explorer.menu.trash', 'explorer.delete'),
    );
  }
  items.push(separator);
  if (paths.length > 0 && !caps.localPaths) items.push(item('download', 'explorer.menu.download'));
  if (caps.revealInFinder)
    items.push(item('reveal', 'explorer.menu.reveal', 'explorer.revealInFinder'));
  items.push(item('terminalHere', 'explorer.menu.terminalHere'));

  let choice: string | null;
  try {
    choice = await call(bridge.menus.popup(items));
  } catch {
    return;
  }
  const workspaceId = active.workspace.id;
  const targets = paths.length > 0 ? paths : [active.tree.root];
  const dir = onBackground ? active.tree.root : targetDirectory(active);
  if (choice === null) return;
  switch (choice) {
    case 'open':
      for (const path of paths) openPinned(path);
      break;
    case 'openToSide':
      for (const path of paths) openPinned(path, true);
      break;
    case 'openPreview':
      if (single)
        openingFiles([single], () => {
          openFile({ path: single, view: 'preview' });
        });
      break;
    case 'openDefault':
      for (const path of paths) openDefault(workspaceId, path);
      break;
    case 'openDiff':
      if (single)
        openingFiles([single], () => {
          openDiff(single);
        });
      break;
    case 'newFile':
    case 'newFolder':
      if (dir !== active.tree.root) expand(workspaceId, dir);
      setEditing(workspaceId, {
        kind: 'new',
        parent: dir,
        type: choice === 'newFile' ? 'file' : 'directory',
      });
      break;
    case 'cut':
    case 'copy':
      copyToClipboard(workspaceId, paths, choice);
      break;
    case 'paste':
      await paste(workspaceId, dir);
      break;
    case 'duplicate':
      await transfer(workspaceId, 'duplicate', paths, active.tree.root);
      break;
    case 'copyPath':
    case 'copyRelativePath':
      copyPaths(workspaceId, targets, choice === 'copyRelativePath');
      break;
    case 'rename':
      if (single) setEditing(workspaceId, { kind: 'rename', path: single });
      break;
    case 'delete':
      await deletePaths(workspaceId, paths);
      break;
    case 'reveal':
      for (const path of targets) revealInFinder(path);
      break;
    case 'terminalHere':
      openTerminalHere(workspaceId, dir);
      break;
    case 'download':
      await download(workspaceId, paths);
      break;
    default:
      break;
  }
}
