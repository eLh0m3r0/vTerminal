import { createContext, useContext, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { formatKeybinding } from '@shared/commands/keybinding';
import { SIDEBAR_LIMITS, type Tab, type Workspace } from '@shared/state/schema';
import { WORKSPACE_COLORS, type WorkspaceColor } from '@shared/themes/types';
import { IconButton } from '../../components/Button';
import { Icon } from '../../components/Icon';
import { InlineRename } from '../../components/InlineRename';
import { keybindingFor, runCommand } from '../../commands/registry';
import { t as translate, useT } from '../../i18n';
import { bridge, call, filesBridge } from '../../ipc';
import { useSettings } from '../../store/settings';
import { startRename, stopRename, useUi } from '../../store/ui';
import {
  moveTab,
  moveWorkspace,
  renameTab,
  renameWorkspace,
  selectTab,
  selectWorkspace,
  setLeftSidebar,
  setWorkspaceColor,
  terminalsWorkspace,
  toggleWorkspaceCollapsed,
  useWorkspaces,
} from '../../store/workspace';
import {
  closeTab,
  closeWorkspace,
  openFolderAsWorkspace,
  revealWorkspace,
} from '../../workbench/actions';
import { activeDrag, endDrag, startDrag } from '../panes/dnd';
import {
  handleSshMenuChoice,
  showAddWorkspaceMenu,
  sshWorkspaceMenuItems,
  workspaceCan,
} from '../ssh/actions';
import { SshBadge } from '../ssh/indicators';
import { GitBadge } from '../explorer/GitBadge';
import { showTabMenu } from '../tabs/tabMenu';
import { AttentionButton } from '../agents/AttentionList';
import { WorkspaceAgents } from '../agents/WorkspaceAgents';
import { TabTitle } from '../tabs/TabTitle';
import { tabStatusLabel, useTabStatus } from '../tabs/useTabInfo';
import { focusActivePane } from '../../workbench/focus';
import { leftSidebarMinWidth } from '../../theme/appearance-values';
import { ActionBar, RailActions } from './ActionBar';
import { SidebarResizer } from './SidebarResizer';
import './sidebar.css';

function shortcut(commandId: string): string | undefined {
  const binding = keybindingFor(commandId);
  return binding ? formatKeybinding(binding) : undefined;
}

async function showWorkspaceMenu(
  workspace: Workspace,
  index: number,
  count: number,
): Promise<void> {
  const theme = useSettings.getState().theme;
  const sshItems = await sshWorkspaceMenuItems(workspace);
  const choice = await call(
    bridge.menus.popup([
      ...sshItems,
      { id: 'rename', label: translate('commands.workspace.rename') },
      {
        label: translate('workspaces.color'),
        submenu: WORKSPACE_COLORS.map((color) => ({
          id: `color:${color}`,
          label: translate(`workspaces.colors.${color}`),
          type: 'radio' as const,
          checked: workspace.color === color,
          swatch: theme.workspace[color],
        })),
      },
      ...(workspaceCan(workspace, 'revealInFinder')
        ? [{ id: 'reveal', label: translate('commands.workspace.revealInFinder') }]
        : []),
      { type: 'separator' },
      { id: 'up', label: translate('workspaces.moveUp'), enabled: index > 0 },
      { id: 'down', label: translate('workspaces.moveDown'), enabled: index < count - 1 },
      { type: 'separator' },
      { id: 'close', label: translate('commands.workspace.close') },
    ]),
  );
  if (choice === null || handleSshMenuChoice(workspace, choice)) return;
  if (choice === 'rename') startRename('workspace', workspace.id);
  else if (choice === 'reveal') revealWorkspace(workspace.id);
  else if (choice === 'up') moveWorkspace(workspace.id, index - 1);
  else if (choice === 'down') moveWorkspace(workspace.id, index + 1);
  else if (choice === 'close') await closeWorkspace(workspace.id);
  else if (choice.startsWith('color:'))
    setWorkspaceColor(workspace.id, choice.slice('color:'.length) as WorkspaceColor);
}

/** Folders dragged in from Finder become workspaces. */
function droppedFolders(event: React.DragEvent): string[] {
  return [...event.dataTransfer.files]
    .map((file) => filesBridge.pathForFile(file))
    .filter((path) => path !== '');
}

function isExternalFileDrag(event: React.DragEvent): boolean {
  return activeDrag() === null && event.dataTransfer.types.includes('Files');
}

/**
 * Roving focus in the workspaces tree: exactly one row is in the Tab order — the one the
 * keyboard was last on, else the selected tab (or the active workspace).
 */
interface Roving {
  readonly focusKey: string | null;
  readonly setFocusKey: (key: string) => void;
}
const RovingContext = createContext<Roving>({ focusKey: null, setFocusKey: () => undefined });

function useRovingTabIndex(key: string, selected: boolean): number {
  const { focusKey } = useContext(RovingContext);
  if (focusKey !== null) return focusKey === key ? 0 : -1;
  return selected ? 0 : -1;
}

/** Arrow keys, Home/End and Escape shared by every row of the tree. */
function onTreeKeyDown(event: React.KeyboardEvent<HTMLElement>): void {
  if (event.target instanceof HTMLInputElement || event.defaultPrevented) return;
  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')];
  const current =
    event.target instanceof Element ? event.target.closest('[role="treeitem"]') : null;
  const index = current instanceof HTMLElement ? rows.indexOf(current) : -1;
  let next: HTMLElement | undefined;
  if (event.key === 'ArrowDown') next = rows[Math.min(rows.length - 1, index + 1)];
  else if (event.key === 'ArrowUp') next = rows[Math.max(0, index - 1)];
  else if (event.key === 'Home') next = rows[0];
  else if (event.key === 'End') next = rows[rows.length - 1];
  else if (event.key === 'Escape') {
    event.preventDefault();
    focusActivePane();
    return;
  } else return;
  event.preventDefault();
  next?.focus();
}

function TabRow({
  tab,
  workspace,
  index,
  selected,
}: {
  readonly tab: Tab;
  readonly workspace: Workspace;
  readonly index: number;
  readonly selected: boolean;
}): React.JSX.Element {
  const t = useT();
  const status = useTabStatus(tab);
  const renaming = useUi(
    (state) => state.renaming?.kind === 'sidebar-tab' && state.renaming.id === tab.id,
  );
  const [drop, setDrop] = useState<'before' | 'after' | null>(null);
  const key = `t:${tab.id}`;
  const tabIndex = useRovingTabIndex(key, selected);
  const { setFocusKey } = useContext(RovingContext);
  return (
    <li
      className={`sidebar-tab${selected ? ' sidebar-tab--selected' : ''}${drop ? ` sidebar-tab--drop-${drop}` : ''}`}
      role="treeitem"
      aria-selected={selected}
      aria-level={2}
      tabIndex={tabIndex}
      onFocus={(event) => {
        if (event.target === event.currentTarget) setFocusKey(key);
      }}
      draggable={!renaming}
      data-tab-id={tab.id}
      onClick={() => {
        selectTab(tab.id);
      }}
      onDoubleClick={() => {
        startRename('sidebar-tab', tab.id);
      }}
      onKeyDown={(event) => {
        if (renaming || event.target !== event.currentTarget) return;
        if (event.key === 'F2') startRename('sidebar-tab', tab.id);
        else if (event.key === 'Enter') {
          // Enter opens the tab and hands the keyboard to it; Space only selects.
          selectTab(tab.id);
          window.requestAnimationFrame(focusActivePane);
        } else if (event.key === ' ') selectTab(tab.id);
        else if (event.key === 'Backspace' && event.metaKey) void closeTab(tab.id);
        else if (event.key === 'ArrowLeft')
          event.currentTarget
            .closest('.sidebar-workspace')
            ?.querySelector<HTMLElement>('.sidebar-workspace__row')
            ?.focus();
        else return;
        event.preventDefault();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        void showTabMenu(tab.id, 'sidebar-tab');
      }}
      onDragStart={(event) => {
        event.stopPropagation();
        startDrag(event, { kind: 'tab', tabId: tab.id });
      }}
      onDragEnd={endDrag}
      onDragOver={(event) => {
        if (activeDrag()?.kind !== 'tab') return;
        event.preventDefault();
        event.stopPropagation();
        const rect = event.currentTarget.getBoundingClientRect();
        setDrop(event.clientY < rect.top + rect.height / 2 ? 'before' : 'after');
      }}
      onDragLeave={() => {
        setDrop(null);
      }}
      onDrop={(event) => {
        const payload = activeDrag();
        const side = drop;
        setDrop(null);
        endDrag();
        if (payload?.kind !== 'tab' || side === null) return;
        event.preventDefault();
        event.stopPropagation();
        moveTab(payload.tabId, workspace.id, side === 'before' ? index : index + 1);
      }}
    >
      <span
        className={`sidebar-tab__status${status ? ` sidebar-tab__status--${status}` : ''}`}
        aria-hidden="true"
      />
      {renaming ? (
        <InlineRename
          className="sidebar__rename"
          value={tab.title ?? ''}
          label={t('tabs.renamePlaceholder')}
          onCommit={(value) => {
            renameTab(tab.id, value);
            stopRename();
          }}
          onCancel={stopRename}
        />
      ) : (
        <span className="sidebar-tab__title">
          <TabTitle tab={tab} />
        </span>
      )}
      {status && <span className="visually-hidden">{tabStatusLabel(t, status)}</span>}
      <IconButton
        size="sm"
        icon="close"
        className="sidebar-tab__close"
        label={t('tabs.close')}
        tabIndex={-1}
        onClick={(event) => {
          event.stopPropagation();
          void closeTab(tab.id);
        }}
      />
    </li>
  );
}

function WorkspaceGroup({
  workspace,
  index,
  count,
  active,
}: {
  readonly workspace: Workspace;
  readonly index: number;
  readonly count: number;
  readonly active: boolean;
}): React.JSX.Element {
  const t = useT();
  const renaming = useUi(
    (state) => state.renaming?.kind === 'workspace' && state.renaming.id === workspace.id,
  );
  const [drop, setDrop] = useState<'before' | 'after' | 'into' | null>(null);
  const expanded = !workspace.collapsed;
  const key = `w:${workspace.id}`;
  const hasSelectedTab = active && workspace.tabs.some((tab) => tab.id === workspace.activeTabId);
  const tabIndex = useRovingTabIndex(key, active && !(expanded && hasSelectedTab));
  const showBranch = useSettings((state) => state.values['appearance.workspaceBranch']);
  const { setFocusKey } = useContext(RovingContext);
  return (
    <li
      className={`sidebar-workspace${active ? ' sidebar-workspace--active' : ''}`}
      role="none"
      data-kind={workspace.kind}
      style={{ '--workspace-color': `var(--workspace-${workspace.color})` } as React.CSSProperties}
    >
      <div
        className={`sidebar-workspace__row${active ? ' sidebar-workspace__row--active' : ''}${drop ? ` sidebar-workspace__row--drop-${drop}` : ''}`}
        role="treeitem"
        aria-level={1}
        aria-expanded={expanded}
        aria-selected={active}
        tabIndex={tabIndex}
        onFocus={(event) => {
          if (event.target === event.currentTarget) setFocusKey(key);
        }}
        draggable={!renaming}
        data-workspace-id={workspace.id}
        style={
          { '--workspace-color': `var(--workspace-${workspace.color})` } as React.CSSProperties
        }
        onClick={() => {
          selectWorkspace(workspace.id);
        }}
        onDoubleClick={() => {
          startRename('workspace', workspace.id);
        }}
        onKeyDown={(event) => {
          if (renaming || event.target !== event.currentTarget) return;
          if (event.key === 'F2') startRename('workspace', workspace.id);
          else if (event.key === 'Enter' || event.key === ' ') selectWorkspace(workspace.id);
          else if (event.key === 'Backspace' && event.metaKey) void closeWorkspace(workspace.id);
          else if (event.key === 'ArrowRight' && !expanded) toggleWorkspaceCollapsed(workspace.id);
          else if (event.key === 'ArrowLeft' && expanded) toggleWorkspaceCollapsed(workspace.id);
          // → on an open workspace and ↓ both reach its first tab (handled by the tree).
          else if (event.key === 'ArrowRight' && workspace.tabs.length > 0) return;
          else return;
          event.preventDefault();
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          void showWorkspaceMenu(workspace, index, count);
        }}
        onDragStart={(event) => {
          startDrag(event, { kind: 'workspace', workspaceId: workspace.id });
        }}
        onDragEnd={endDrag}
        onDragOver={(event) => {
          const payload = activeDrag();
          if (payload?.kind === 'workspace') {
            event.preventDefault();
            const rect = event.currentTarget.getBoundingClientRect();
            setDrop(event.clientY < rect.top + rect.height / 2 ? 'before' : 'after');
          } else if (payload?.kind === 'tab') {
            event.preventDefault();
            setDrop('into');
          }
        }}
        onDragLeave={() => {
          setDrop(null);
        }}
        onDrop={(event) => {
          const payload = activeDrag();
          const side = drop;
          setDrop(null);
          endDrag();
          if (!payload || side === null) return;
          event.preventDefault();
          event.stopPropagation();
          if (payload.kind === 'workspace') {
            const from = useWorkspaces
              .getState()
              .workspaces.findIndex((w) => w.id === payload.workspaceId);
            const target = side === 'before' ? index : index + 1;
            moveWorkspace(payload.workspaceId, from < target ? target - 1 : target);
          } else if (payload.kind === 'tab') {
            moveTab(payload.tabId, workspace.id, workspace.tabs.length);
          }
        }}
      >
        <button
          type="button"
          className="sidebar-workspace__chevron"
          aria-label={expanded ? t('workspaces.collapse') : t('workspaces.expand')}
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation();
            toggleWorkspaceCollapsed(workspace.id);
          }}
        >
          <Icon name={expanded ? 'chevronDown' : 'chevronRight'} size={12} />
        </button>
        <span className="sidebar-workspace__avatar" aria-hidden="true">
          {workspace.kind === 'sessions' ? (
            <Icon name="restart" size={12} />
          ) : (
            workspace.name.slice(0, 1).toUpperCase()
          )}
        </span>
        <span className="sidebar-workspace__text">
          {renaming ? (
            <InlineRename
              className="sidebar__rename"
              value={workspace.name}
              label={t('commands.workspace.rename')}
              onCommit={(value) => {
                renameWorkspace(workspace.id, value);
                stopRename();
              }}
              onCancel={stopRename}
            />
          ) : (
            // The name takes the width that is left after the few trailing marks.
            <span
              className="sidebar-workspace__name"
              title={workspace.root ?? t('sessions.recovered.detail')}
            >
              {workspace.name}
            </span>
          )}
          {/* Only what needs attention trails the name: SSH state, agents, (opt-in) the branch. */}
          <span className="sidebar-workspace__meta">
            <SshBadge workspace={workspace} />
            {showBranch && !renaming && <GitBadge workspaceId={workspace.id} />}
            <WorkspaceAgents workspace={workspace} />
          </span>
        </span>
        <IconButton
          size="sm"
          icon="more"
          className="sidebar-workspace__more"
          label={t('workspaces.menu')}
          tabIndex={-1}
          onClick={(event) => {
            event.stopPropagation();
            void showWorkspaceMenu(workspace, index, count);
          }}
        />
      </div>
      {expanded && workspace.tabs.length > 0 && (
        <ul className="sidebar-workspace__tabs" role="group">
          {workspace.tabs.map((tab, tabIndex) => (
            <TabRow
              key={tab.id}
              tab={tab}
              workspace={workspace}
              index={tabIndex}
              selected={active && tab.id === workspace.activeTabId}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

function Rail(): React.JSX.Element {
  const t = useT();
  const workspaces = useWorkspaces(useShallow((state) => projectWorkspaces(state.workspaces)));
  const loose = useWorkspaces((state) => terminalsWorkspace(state));
  const activeId = useWorkspaces((state) => state.activeWorkspaceId);
  return (
    <nav className="sidebar sidebar--rail" aria-label={t('workspaces.sidebarLabel')}>
      <div className="sidebar__titlebar" />
      <ul className="rail__list">
        {workspaces.map((workspace, index) => (
          <li key={workspace.id}>
            <button
              type="button"
              className={`rail__workspace${workspace.id === activeId ? ' rail__workspace--active' : ''}`}
              style={
                {
                  '--workspace-color': `var(--workspace-${workspace.color})`,
                } as React.CSSProperties
              }
              aria-label={workspace.name}
              aria-current={workspace.id === activeId ? 'true' : undefined}
              title={workspace.name}
              onClick={() => {
                selectWorkspace(workspace.id);
              }}
              onContextMenu={(event) => {
                event.preventDefault();
                void showWorkspaceMenu(workspace, index, workspaces.length);
              }}
            >
              {workspace.kind === 'sessions' ? (
                <Icon name="restart" size={14} aria-hidden="true" />
              ) : (
                workspace.name.slice(0, 1).toUpperCase()
              )}
              <WorkspaceAgents workspace={workspace} compact />
            </button>
          </li>
        ))}
      </ul>
      {loose && (
        <button
          type="button"
          className={`rail__workspace rail__workspace--terminals${loose.id === activeId ? ' rail__workspace--active' : ''}`}
          aria-label={t('workspaces.terminals.label')}
          aria-current={loose.id === activeId ? 'true' : undefined}
          title={t('workspaces.terminals.label')}
          onClick={() => {
            selectWorkspace(loose.id);
          }}
        >
          <Icon name="terminal" size={14} aria-hidden="true" />
          <WorkspaceAgents workspace={loose} compact />
        </button>
      )}
      <div className="rail__footer">
        <RailActions />
        <IconButton
          icon="terminal"
          label={t('workspaces.terminals.new')}
          {...(shortcut('terminal.newLoose') ? { shortcut: shortcut('terminal.newLoose') } : {})}
          onClick={() => {
            runCommand('terminal.newLoose');
          }}
        />
        <IconButton
          icon="plus"
          label={t('workspaces.add')}
          onClick={() => {
            void showAddWorkspaceMenu(() => void openFolderAsWorkspace());
          }}
        />
        <IconButton
          icon="sidebarLeft"
          data-sidebar-toggle="left"
          label={t('workspaces.expandSidebar')}
          {...(shortcut('view.toggleLeftSidebar')
            ? { shortcut: shortcut('view.toggleLeftSidebar') }
            : {})}
          onClick={() => {
            runCommand('view.toggleLeftSidebar');
          }}
        />
      </div>
    </nav>
  );
}

/** The project workspaces (local, SSH, recovered sessions) — not the loose terminals group. */
function projectWorkspaces(workspaces: readonly Workspace[]): Workspace[] {
  return workspaces.filter((workspace) => workspace.kind !== 'terminals');
}

/**
 * Loose terminals (File › New Terminal): their own group below the project workspaces, with a
 * terminal icon and header of its own; when there are none, just the New Terminal button.
 */
function TerminalsSection(): React.JSX.Element {
  const t = useT();
  const workspace = useWorkspaces((state) => terminalsWorkspace(state));
  const active = useWorkspaces(
    (state) => workspace !== null && state.activeWorkspaceId === workspace.id,
  );
  const [focusKey, setFocusKey] = useState<string | null>(null);
  const keys = shortcut('terminal.newLoose');
  if (!workspace) {
    return (
      <div className="sidebar-terminals sidebar-terminals--empty">
        <button
          type="button"
          className="sidebar-terminals__new"
          onClick={() => {
            runCommand('terminal.newLoose');
          }}
        >
          <Icon name="terminal" size={14} />
          <span className="sidebar-terminals__new-label">{t('workspaces.terminals.new')}</span>
          {keys && (
            <kbd className="sidebar-terminals__keys" aria-hidden="true">
              {keys}
            </kbd>
          )}
        </button>
      </div>
    );
  }
  return (
    <section
      className={`sidebar-terminals${active ? ' sidebar-terminals--active' : ''}`}
      aria-label={t('workspaces.terminals.label')}
      data-terminals=""
    >
      <div className="sidebar__section-header sidebar-terminals__header">
        <Icon name="terminal" size={13} className="sidebar-terminals__icon" />
        <span className="sidebar__section-title">{t('workspaces.terminals.title')}</span>
        <IconButton
          size="sm"
          icon="plus"
          label={t('workspaces.terminals.new')}
          {...(keys ? { shortcut: keys } : {})}
          onClick={() => {
            runCommand('terminal.newLoose');
          }}
        />
      </div>
      <RovingContext.Provider value={{ focusKey, setFocusKey }}>
        <ul
          className="sidebar-terminals__list"
          role="tree"
          aria-label={t('workspaces.terminals.label')}
          onKeyDown={onTreeKeyDown}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusKey(null);
          }}
        >
          {workspace.tabs.map((tab, tabIndex) => (
            <TabRow
              key={tab.id}
              tab={tab}
              workspace={workspace}
              index={tabIndex}
              selected={active && tab.id === workspace.activeTabId}
            />
          ))}
        </ul>
      </RovingContext.Provider>
    </section>
  );
}

export function LeftSidebar({ rail }: { readonly rail: boolean }): React.JSX.Element {
  const t = useT();
  const workspaces = useWorkspaces(useShallow((state) => projectWorkspaces(state.workspaces)));
  const activeId = useWorkspaces((state) => state.activeWorkspaceId);
  const storedWidth = useWorkspaces((state) => state.leftSidebar.width);
  // A larger interface size widens the minimum so every action bar button fits.
  const minWidth = useSettings((state) =>
    leftSidebarMinWidth(state.values, SIDEBAR_LIMITS.left.min),
  );
  const width = Math.max(storedWidth, minWidth);
  const [fileDrop, setFileDrop] = useState(false);
  const [focusKey, setFocusKey] = useState<string | null>(null);
  if (rail) return <Rail />;
  return (
    <nav
      className={`sidebar sidebar--left${fileDrop ? ' sidebar--file-drop' : ''}`}
      style={{ width }}
      aria-label={t('workspaces.sidebarLabel')}
      onDragOver={(event) => {
        if (!isExternalFileDrag(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setFileDrop(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setFileDrop(false);
      }}
      onDrop={(event) => {
        if (!isExternalFileDrag(event)) return;
        event.preventDefault();
        setFileDrop(false);
        for (const path of droppedFolders(event)) void openFolderAsWorkspace(path);
      }}
    >
      <div className="sidebar__titlebar">
        <IconButton
          icon="sidebarLeft"
          data-sidebar-toggle="left"
          label={t('workspaces.collapseSidebar')}
          {...(shortcut('view.toggleLeftSidebar')
            ? { shortcut: shortcut('view.toggleLeftSidebar') }
            : {})}
          onClick={() => {
            runCommand('view.toggleLeftSidebar');
          }}
        />
      </div>
      <div className="sidebar__section-header">
        <span className="sidebar__section-title">{t('workspaces.sidebarLabel')}</span>
        <AttentionButton placement="sidebar" />
        <IconButton
          size="sm"
          icon="plus"
          label={t('workspaces.add')}
          {...(shortcut('workspace.openFolder')
            ? { shortcut: shortcut('workspace.openFolder') }
            : {})}
          onClick={() => {
            void showAddWorkspaceMenu(() => void openFolderAsWorkspace());
          }}
        />
      </div>
      <RovingContext.Provider value={{ focusKey, setFocusKey }}>
        <ul
          className="sidebar__tree"
          role="tree"
          aria-label={t('workspaces.sidebarLabel')}
          data-workspaces-tree=""
          onKeyDown={onTreeKeyDown}
          onBlur={(event) => {
            // Leaving the tree: the selected row is the way back in again.
            if (!event.currentTarget.contains(event.relatedTarget)) setFocusKey(null);
          }}
        >
          {workspaces.map((workspace, index) => (
            <WorkspaceGroup
              key={workspace.id}
              workspace={workspace}
              index={index}
              count={workspaces.length}
              active={workspace.id === activeId}
            />
          ))}
        </ul>
      </RovingContext.Provider>
      <TerminalsSection />
      <ActionBar />
      <SidebarResizer
        side="left"
        width={width}
        onResize={(next) => {
          setLeftSidebar({ width: Math.max(next, minWidth) });
        }}
      />
    </nav>
  );
}
