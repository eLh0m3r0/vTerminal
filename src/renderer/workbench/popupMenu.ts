/**
 * Native context menus built from the command registry (UX review 2, B8): labels, shortcuts
 * and enabled states come from the commands, so a context menu always matches the menu bar and
 * the keyboard. The thing that was right-clicked is made active first, so the commands act on it.
 * Loaded on the first right-click (`openMenus()` in ./contextMenus), not with the app.
 */
import { effectiveKeybindings, getCommand } from '@shared/commands';
import { menuBinding, toAccelerator } from '@shared/commands/keybinding';
import type { ContextMenuItem } from '@shared/ipc/services/menus';
import { allItems, findPane } from '@shared/layout';
import { isEnabled, runCommand } from '../commands/registry';
import { t } from '../i18n';
import { bridge, call } from '../ipc';
import { useSettings } from '../store/settings';
import { recordPaneFocus } from '../store/ui';
import { activateItem, activeTab, focusPane } from '../store/workspace';
import type { TerminalController } from '../features/terminal/controller';
import { selectionPath } from '../features/terminal/pathLinks';
import { logWarning } from './report';

export interface CustomEntry {
  readonly id: string;
  readonly label: string;
  readonly enabled?: boolean;
  readonly checked?: boolean;
  readonly run: () => void;
}

/** A command whose enabled state the caller knows better (e.g. Copy needs a selection). */
export interface CommandEntry {
  readonly command: string;
  readonly enabled: boolean;
}

/** A command id, `'separator'`, or an entry that is not a command (e.g. "Copy Branch Name"). */
export type MenuEntry = string | CommandEntry | CustomEntry;

export async function popupMenu(entries: readonly MenuEntry[]): Promise<void> {
  const bindings = effectiveKeybindings(useSettings.getState().values.keybindings);
  const items: ContextMenuItem[] = [];
  const custom = new Map<string, () => void>();
  for (const entry of entries) {
    if (entry === 'separator') {
      if (items.length > 0 && items[items.length - 1]?.type !== 'separator')
        items.push({ type: 'separator' });
    } else if (typeof entry === 'string' || 'command' in entry) {
      const id = typeof entry === 'string' ? entry : entry.command;
      const command = getCommand(id);
      if (!command) continue;
      const binding = menuBinding(bindings.get(id));
      items.push({
        id,
        label: t(command.titleKey, command.titleParams),
        enabled: isEnabled(command) && (typeof entry === 'string' || entry.enabled),
        ...(binding ? { accelerator: toAccelerator(binding) } : {}),
      });
    } else {
      const id = `custom:${entry.id}`;
      custom.set(id, entry.run);
      items.push({
        id,
        label: entry.label,
        enabled: entry.enabled ?? true,
        ...(entry.checked !== undefined
          ? { type: 'checkbox' as const, checked: entry.checked }
          : {}),
      });
    }
  }
  while (items[items.length - 1]?.type === 'separator') items.pop();
  if (items.length === 0) return;
  const choice = await call(bridge.menus.popup(items)).catch((error: unknown) => {
    logWarning('context menu failed', error);
    return null;
  });
  if (choice === null) return;
  const run = custom.get(choice);
  if (run) run();
  else runCommand(choice);
}

/** Context menu of an item (its tab in the pane header, or the header of a one-item pane). */
export async function showItemMenu(tabId: string, paneId: string, itemId: string): Promise<void> {
  focusPane(tabId, paneId);
  recordPaneFocus(tabId, paneId);
  activateItem(tabId, paneId, itemId);
  const location = activeTab();
  const pane = location ? findPane(location.tab.layout, paneId) : null;
  const item = pane?.items.find((candidate) => candidate.id === itemId);
  const fileItem = item !== undefined && 'path' in item.props;
  await popupMenu([
    'pane.splitRight',
    'pane.splitDown',
    'pane.toggleZoom',
    'separator',
    ...(location && allItems(location.tab.layout).length > 1 ? ['item.moveToNewTab'] : []),
    'separator',
    ...(fileItem ? ['editor.copyPath', 'editor.revealInExplorer', 'editor.revealInFinder'] : []),
    'separator',
    'item.close',
    ...((pane?.items.length ?? 0) > 1 ? ['item.closeOthers'] : []),
  ]);
}

/** Right-click in a terminal: clipboard, find, splits, and the selection as a path. */
export async function showTerminalMenu(controller: TerminalController): Promise<void> {
  controller.focus();
  const selection = controller.hasSelection;
  await popupMenu([
    { command: 'terminal.copy', enabled: selection },
    'terminal.paste',
    'terminal.selectAll',
    'separator',
    ...(selection && selectionPath(controller.selection) ? ['terminal.openSelection'] : []),
    'separator',
    'edit.find',
    'terminal.clear',
    'separator',
    'pane.splitRight',
    'pane.splitDown',
    'separator',
    'item.close',
  ]);
}
