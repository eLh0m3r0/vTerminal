import { useShallow } from 'zustand/react/shallow';
import { formatKeybinding } from '@shared/commands/keybinding';
import type { PaneItem } from '@shared/items';
import { findPane, listPanes } from '@shared/layout';
import { IconButton } from '../../components/Button';
import { keybindingFor, runCommand } from '../../commands/registry';
import { useT } from '../../i18n';
import { definitionFor } from '../../items/registry';
import { useSettings } from '../../store/settings';
import { activeWorkspace, useWorkspaces } from '../../store/workspace';
import { openMenus } from '../../workbench/contextMenus';
import { AgentBadge } from '../agents/AgentBadge';
import { paneHeaderHidden, useTabBarShown } from '../tabs/tabBarShown';
import '../../components/toolbar.css';

function shortcut(commandId: string): { shortcut?: string } {
  const binding = keybindingFor(commandId);
  return binding ? { shortcut: formatKeybinding(binding) } : {};
}

/** The active item's own controls (its type decides; e.g. a Markdown file's view switch). */
export function ItemControls({ item }: { readonly item: PaneItem }): React.JSX.Element | null {
  const Controls = definitionFor(item).HeaderControls as
    React.ComponentType<{ readonly item: PaneItem }> | undefined;
  return Controls ? <Controls item={item} /> : null;
}

/**
 * Pane actions at the end of the tab bar (docs/DESIGN.md › Pane headers): Split Right, Split
 * Down and — with two or more panes — Zoom act on the active pane. When that pane has no header
 * of its own (alone in its tab, one item), its agent badge, its item's controls and its "…" menu
 * sit here too.
 * In a narrow bar the split buttons give way to "…" (container query in toolbar.css).
 */
export function PaneActions(): React.JSX.Element | null {
  const t = useT();
  const mode = useSettings((state) => state.values['appearance.paneHeader']);
  const tabBarShown = useTabBarShown();
  const info = useWorkspaces(
    useShallow((state) => {
      const workspace = activeWorkspace(state);
      const tab = workspace?.tabs.find((candidate) => candidate.id === workspace.activeTabId);
      if (!tab) return null;
      const panes = listPanes(tab.layout);
      const pane = findPane(tab.layout, tab.activePaneId) ?? panes[0];
      if (!pane) return null;
      return {
        tabId: tab.id,
        paneId: pane.id,
        item: pane.items.find((item) => item.id === pane.activeItemId) ?? pane.items[0],
        panes: panes.length,
        items: pane.items.length,
        zoomed: tab.zoomedPaneId !== undefined,
      };
    }),
  );
  if (!info) return null;
  const { tabId, paneId, item, panes, items, zoomed } = info;
  const headerless = paneHeaderHidden({ mode, tabBarShown, panes, items, zoomed });
  const showMenu = (): void => {
    if (item) void openMenus().then((menus) => menus.showItemMenu(tabId, paneId, item.id));
  };
  return (
    <div className="pane-actions" role="toolbar" aria-label={t('panes.actions')}>
      {headerless && item?.type === 'terminal' && <AgentBadge sessionId={item.props.sessionId} />}
      {headerless && item && <ItemControls key={item.id} item={item} />}
      <IconButton
        icon="splitRight"
        data-overflow="narrow"
        label={t('commands.pane.splitRight')}
        {...shortcut('pane.splitRight')}
        onClick={() => {
          runCommand('pane.splitRight');
        }}
      />
      <IconButton
        icon="splitDown"
        data-overflow="narrow"
        label={t('commands.pane.splitDown')}
        {...shortcut('pane.splitDown')}
        onClick={() => {
          runCommand('pane.splitDown');
        }}
      />
      {(panes > 1 || zoomed) && (
        <IconButton
          icon={zoomed ? 'restore' : 'maximize'}
          data-overflow="narrow"
          label={zoomed ? t('panes.unzoom') : t('commands.pane.toggleZoom')}
          pressed={zoomed}
          {...shortcut('pane.toggleZoom')}
          onClick={() => {
            runCommand('pane.toggleZoom');
          }}
        />
      )}
      {item && (
        <IconButton
          icon="more"
          className={headerless ? 'pane-actions__more' : 'toolbar-more'}
          label={t('panes.actions')}
          onClick={showMenu}
        />
      )}
    </div>
  );
}
