import { useEffect, useState } from 'react';
import { formatKeybinding } from '@shared/commands/keybinding';
import type { PaneItem } from '@shared/items';
import type { Tab, Workspace } from '@shared/state/schema';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { InlineRename } from '../../components/InlineRename';
import { useEdgeFade } from '../../components/useEdgeFade';
import { definitionFor } from '../../items/registry';
import { keybindingFor, runCommand } from '../../commands/registry';
import { useT } from '../../i18n';
import { startRename, stopRename, useUi } from '../../store/ui';
import {
  activeWorkspace,
  moveTab,
  renameTab,
  selectTab,
  useWorkspaces,
} from '../../store/workspace';
import { closeTab, newTab } from '../../workbench/actions';
import { useSettings } from '../../store/settings';
import { inScope } from '@shared/savedCommands/model';
import { showSavedCommandsMenu } from '../savedCommands';
import { activeDrag, endDrag, startDrag } from '../panes/dnd';
import { PaneActions } from '../panes/PaneActions';
import { showTabMenu } from './tabMenu';
import { primaryItem } from './tabTitles';
import { TabTitle } from './TabTitle';
import { tabStatusLabel, useTabStatus } from './useTabInfo';
import './tabs.css';

function shortcut(commandId: string): string | undefined {
  const binding = keybindingFor(commandId);
  return binding ? formatKeybinding(binding) : undefined;
}

/** Title text (or the rename field). */
function TabLabel({
  tab,
  renaming,
}: {
  readonly tab: Tab;
  readonly renaming: boolean;
}): React.JSX.Element {
  const t = useT();
  if (renaming) {
    return (
      <InlineRename
        className="tab__rename"
        value={tab.title ?? ''}
        label={t('tabs.renamePlaceholder')}
        onCommit={(value) => {
          renameTab(tab.id, value);
          stopRename();
        }}
        onCancel={stopRename}
      />
    );
  }
  return (
    <span className="tab__title">
      <TabTitle tab={tab} />
    </span>
  );
}

/** Unsaved changes of the tab's file: a dot after its title (the pane may have no header). */
function TabModified({ item }: { readonly item: PaneItem }): React.JSX.Element | null {
  const t = useT();
  const useModified = definitionFor(item).useModified ?? noModified;
  if (!useModified(item)) return null;
  return <span className="tab__modified" role="img" aria-label={t('panes.modified')} />;
}
const noModified = (): boolean => false;

interface TabButtonProps {
  readonly tab: Tab;
  readonly workspace: Workspace;
  readonly index: number;
  readonly active: boolean;
}

function TabButton({ tab, workspace, index, active }: TabButtonProps): React.JSX.Element {
  const t = useT();
  const status = useTabStatus(tab);
  const item = primaryItem(tab);
  const renaming = useUi((state) => state.renaming?.kind === 'tab' && state.renaming.id === tab.id);
  const [dropSide, setDropSide] = useState<'before' | 'after' | null>(null);

  return (
    <div
      className={`tab${active ? ' tab--active' : ''}${status ? ' tab--status' : ''}${dropSide ? ` tab--drop-${dropSide}` : ''}`}
      role="tab"
      aria-selected={active}
      tabIndex={active ? 0 : -1}
      data-tab-id={tab.id}
      draggable={!renaming}
      onClick={() => {
        selectTab(tab.id);
      }}
      onDoubleClick={() => {
        startRename('tab', tab.id);
      }}
      onAuxClick={(event) => {
        if (event.button === 1) void closeTab(tab.id);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        void showTabMenu(tab.id, 'tab');
      }}
      onKeyDown={(event) => {
        if (event.key === 'F2') {
          event.preventDefault();
          startRename('tab', tab.id);
        }
      }}
      onDragStart={(event) => {
        startDrag(event, { kind: 'tab', tabId: tab.id });
      }}
      onDragEnd={endDrag}
      onDragOver={(event) => {
        if (activeDrag()?.kind !== 'tab') return;
        event.preventDefault();
        const rect = event.currentTarget.getBoundingClientRect();
        setDropSide(event.clientX < rect.left + rect.width / 2 ? 'before' : 'after');
      }}
      onDragLeave={() => {
        setDropSide(null);
      }}
      onDrop={(event) => {
        const payload = activeDrag();
        const side = dropSide;
        setDropSide(null);
        endDrag();
        if (payload?.kind !== 'tab' || side === null) return;
        event.preventDefault();
        moveTab(payload.tabId, workspace.id, side === 'before' ? index : index + 1);
      }}
    >
      <Icon name={item ? definitionFor(item).icon : 'terminal'} size={14} className="tab__icon" />
      <TabLabel tab={tab} renaming={renaming} />
      {item && <TabModified key={item.id} item={item} />}
      {/* One end slot: the attention mark, which the close button takes over on hover. */}
      <span className="tab__end">
        {status && (
          <span
            className={`tab__status tab__status--${status}`}
            aria-label={tabStatusLabel(t, status)}
            role="img"
          />
        )}
        <IconButton
          size="sm"
          icon="close"
          className="tab__close"
          label={t('tabs.close')}
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation();
            void closeTab(tab.id);
          }}
        />
      </span>
    </div>
  );
}

/** Every tab of the workspace as a menu (the strip overflows): titles as the strip shows them. */
function showTabList(strip: HTMLElement | null, workspace: Workspace): void {
  const titles = new Map(
    [...(strip?.querySelectorAll<HTMLElement>('.tab') ?? [])].map((element) => [
      element.dataset['tabId'] ?? '',
      element.querySelector('.tab__title')?.textContent ?? '',
    ]),
  );
  void import('../../workbench/popupMenu').then(({ popupMenu }) =>
    popupMenu(
      workspace.tabs.map((tab) => ({
        id: tab.id,
        label: titles.get(tab.id) ?? tab.id,
        checked: tab.id === workspace.activeTabId,
        run: () => {
          selectTab(tab.id);
        },
      })),
    ),
  );
}

export function TabBar(): React.JSX.Element {
  const t = useT();
  const workspace = useWorkspaces((state) => activeWorkspace(state));
  const rightVisible = useWorkspaces((state) => state.rightSidebar.visible);
  const [strip, setStrip] = useState<HTMLDivElement | null>(null);
  const tabCount = workspace?.tabs.length ?? 0;
  const fade = useEdgeFade(strip, tabCount);
  const activeTabId = workspace?.activeTabId ?? null;
  // The active tab stays in view when the strip scrolls (many tabs, narrow window).
  useEffect(() => {
    strip?.querySelector('.tab--active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [strip, activeTabId, tabCount]);
  const overflowing = fade.start || fade.end;
  // Saved commands offered here (SPEC §4.2): the + button gets a menu of them.
  const hasSaved = useSettings((state) =>
    state.values.savedCommands.some((command) => inScope(command, workspace)),
  );
  return (
    <div className="tab-bar">
      <div
        ref={setStrip}
        className="tab-bar__tabs"
        role="tablist"
        aria-label={t('tabs.barLabel')}
        data-fade-start={fade.start ? 'true' : undefined}
        data-fade-end={fade.end ? 'true' : undefined}
      >
        {workspace?.tabs.map((tab, index) => (
          <TabButton
            key={tab.id}
            tab={tab}
            workspace={workspace}
            index={index}
            active={tab.id === workspace.activeTabId}
          />
        ))}
      </div>
      {workspace && overflowing && (
        <IconButton
          icon="chevronDown"
          className="tab-bar__list"
          label={t('tabs.allTabs', { count: workspace.tabs.length })}
          onClick={() => {
            showTabList(strip, workspace);
          }}
        />
      )}
      {workspace && (
        <IconButton
          icon="plus"
          className="tab-bar__new"
          label={t('tabs.newTab')}
          {...(shortcut('tab.new') ? { shortcut: shortcut('tab.new') } : {})}
          onClick={() => {
            newTab(workspace.id);
          }}
          onContextMenu={(event) => {
            event.preventDefault();
            showSavedCommandsMenu();
          }}
        />
      )}
      {workspace && hasSaved && (
        <IconButton
          icon="chevronDown"
          size="sm"
          className="tab-bar__saved"
          label={t('savedCommands.menuLabel')}
          onClick={() => {
            showSavedCommandsMenu();
          }}
        />
      )}
      <div className="tab-bar__end">
        <PaneActions />
        <span className="tab-bar__separator" aria-hidden="true" />
        <IconButton
          icon="sidebarRight"
          data-sidebar-toggle="right"
          label={t('commands.view.toggleRightSidebar')}
          pressed={rightVisible}
          {...(shortcut('view.toggleRightSidebar')
            ? { shortcut: shortcut('view.toggleRightSidebar') }
            : {})}
          onClick={() => {
            runCommand('view.toggleRightSidebar');
          }}
        />
      </div>
    </div>
  );
}
