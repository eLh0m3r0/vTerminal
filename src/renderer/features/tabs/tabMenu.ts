import { t } from '../../i18n';
import { startRename } from '../../store/ui';
import { selectTab } from '../../store/workspace';
import { openMenus } from '../../workbench/contextMenus';

/** Native context menu of a tab (tab bar and sidebar); renaming happens where it was opened. */
export async function showTabMenu(tabId: string, surface: 'tab' | 'sidebar-tab'): Promise<void> {
  selectTab(tabId);
  const { popupMenu } = await openMenus();
  await popupMenu([
    {
      id: 'rename',
      label: t('commands.tab.rename'),
      run: () => {
        startRename(surface, tabId);
      },
    },
    'tab.duplicate',
    'separator',
    'tab.close',
    'tab.closeOthers',
  ]);
}
