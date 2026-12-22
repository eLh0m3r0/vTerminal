import { Suspense } from 'react';
import { formatKeybinding } from '@shared/commands/keybinding';
import { isFileWorkspace, SIDEBAR_LIMITS } from '@shared/state/schema';
import { keybindingFor, runCommand } from '../../commands/registry';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { activeWorkspace, setRightSidebar, useWorkspaces } from '../../store/workspace';
import { retryableLazy } from '../../workbench/chunks';
import { Region } from '../../components/Region';
import { hideRightSidebar } from '../../workbench/sidebars';
import { SshConnectGate } from '../ssh/ConnectGate';
import { useConnection } from '../ssh/store';
import { SidebarResizer } from '../workspaces/SidebarResizer';
// The tree view is a lazy chunk (initial renderer budget); state and commands are always loaded.
const ExplorerView = retryableLazy(
  () => import('./ExplorerView').then((module) => ({ default: module.ExplorerView })),
  'explorer',
);
import { later } from './actions';
import { ExplorerIcon, type ExplorerIconName } from './icons';
import { useTerminalFolders } from './terminalFolder';
import './explorer.css';
import { rightSidebarMinWidth } from '../../theme/appearance-values';

function shortcut(commandId: string): string | undefined {
  const binding = keybindingFor(commandId);
  return binding ? formatKeybinding(binding) : undefined;
}

function ToolButton({
  icon,
  label,
  commandId,
  onClick,
}: {
  readonly icon: ExplorerIconName;
  readonly label: string;
  readonly commandId?: string;
  readonly onClick: () => void;
}): React.JSX.Element {
  const keys = commandId ? shortcut(commandId) : undefined;
  return (
    <button
      type="button"
      className="icon-button icon-button--sm explorer-tool"
      aria-label={label}
      title={keys ? `${label} (${keys})` : label}
      onClick={onClick}
    >
      <ExplorerIcon name={icon} size={14} />
    </button>
  );
}

// The header's menus load with the explorer's actions.
const showSortMenu = later((actions) => actions.showSortMenu);
const showViewMenu = later((actions) => actions.showViewMenu);

/** Right sidebar: the file explorer of the active workspace. */
export function RightSidebar(): React.JSX.Element {
  const t = useT();
  const storedWidth = useWorkspaces((state) => state.rightSidebar.width);
  // Never narrower than its tools at the current interface size.
  const minWidth = useSettings((state) =>
    rightSidebarMinWidth(state.values, SIDEBAR_LIMITS.right.min),
  );
  const width = Math.max(storedWidth, minWidth);
  const workspace = useWorkspaces((state) => activeWorkspace(state));
  const connection = useConnection(workspace?.kind === 'ssh' ? workspace.sshHost : undefined);
  // A terminal-only workspace has a tree once its terminal's folder is shown.
  const terminalTree = useTerminalFolders(
    (state) => workspace !== null && state.folders[workspace.id]?.kind === 'ok',
  );
  // Tree tools need a tree: an SSH workspace shows its Connect gate until the master is up.
  const hasTree =
    workspace !== null &&
    ((isFileWorkspace(workspace) &&
      (workspace.kind !== 'ssh' || connection?.state === 'connected')) ||
      (!isFileWorkspace(workspace) && terminalTree));
  return (
    <aside
      className="sidebar right-sidebar"
      style={{ width }}
      aria-label={t('shell.rightSidebar.label')}
      data-explorer=""
    >
      <div className="right-sidebar__header">
        <span className="right-sidebar__title">{t('shell.rightSidebar.title')}</span>
        <div className="right-sidebar__tools">
          {hasTree && (
            <>
              <ToolButton
                icon="newFile"
                label={t('explorer.toolbar.newFile')}
                commandId="explorer.newFile"
                onClick={() => runCommand('explorer.newFile')}
              />
              <ToolButton
                icon="newFolder"
                label={t('explorer.toolbar.newFolder')}
                commandId="explorer.newFolder"
                onClick={() => runCommand('explorer.newFolder')}
              />
              <ToolButton
                icon="refresh"
                label={t('explorer.toolbar.refresh')}
                onClick={() => runCommand('explorer.refresh')}
              />
              <ToolButton
                icon="collapse"
                label={t('explorer.toolbar.collapseAll')}
                onClick={() => runCommand('explorer.collapseAll')}
              />
              <ToolButton
                icon="sort"
                label={t('explorer.toolbar.sort')}
                onClick={() => {
                  showSortMenu(workspace.kind);
                }}
              />
              <ToolButton
                icon="more"
                label={t('explorer.toolbar.more')}
                onClick={() => {
                  showViewMenu();
                }}
              />
            </>
          )}
          <ToolButton
            icon="close"
            label={t('shell.rightSidebar.hide')}
            commandId="view.toggleRightSidebar"
            onClick={hideRightSidebar}
          />
        </div>
      </div>
      <div className="right-sidebar__body explorer">
        <SshConnectGate workspace={workspace}>
          <Region name="explorer">
            <Suspense fallback={null}>
              <ExplorerView />
            </Suspense>
          </Region>
        </SshConnectGate>
      </div>
      <SidebarResizer
        side="right"
        width={width}
        onResize={(next) => {
          setRightSidebar({ width: Math.max(next, minWidth) });
        }}
      />
    </aside>
  );
}
