/**
 * Commands behind the context menus (Close Others, Move to New Tab, Close Other Tabs) and the
 * lazy loader of the menus themselves (./popupMenu: built on the first right-click).
 */
import { allItems, findPane } from '@shared/layout';
import { registerCommandHandlers } from '../commands/registry';
import { activeTab, moveItemToNewTab } from '../store/workspace';
import { closeItems } from './actions';
import type * as Popups from './popupMenu';

export function openMenus(): Promise<typeof Popups> {
  return import('./popupMenu');
}

function closeOtherItems(): Promise<boolean> | undefined {
  const location = activeTab();
  const pane = location ? findPane(location.tab.layout, location.tab.activePaneId) : null;
  if (!pane) return undefined;
  return closeItems(
    pane.items.filter((item) => item.id !== pane.activeItemId),
    false,
  );
}

async function closeOtherTabs(): Promise<void> {
  const location = activeTab();
  if (!location) return;
  for (const tab of location.workspace.tabs) {
    if (tab.id === location.tab.id) continue;
    // Stops at the first tab whose close the user cancels (running process, unsaved file).
    if (!(await closeItems(allItems(tab.layout), false))) return;
  }
}

export function installContextMenuCommands(): void {
  registerCommandHandlers({
    'item.closeOthers': async () => {
      await closeOtherItems();
    },
    'item.moveToNewTab': () => {
      const location = activeTab();
      const pane = location ? findPane(location.tab.layout, location.tab.activePaneId) : null;
      if (location && pane && allItems(location.tab.layout).length > 1)
        moveItemToNewTab(pane.activeItemId);
    },
    'tab.closeOthers': closeOtherTabs,
  });
}
