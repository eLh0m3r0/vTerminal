import { Suspense } from 'react';
import { formatKeybinding } from '@shared/commands/keybinding';
import type { ContextMenuItem } from '@shared/ipc/services/menus';
import type { SettingKey } from '@shared/settings';
import { isFileWorkspace } from '@shared/state/schema';
import { keybindingFor, runCommand } from '../../commands/registry';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSettings } from '../../store/settings';
import { activeWorkspace, setRightSidebar, useWorkspaces } from '../../store/workspace';
import { retryableLazy } from '../../workbench/chunks';
import { reportError } from '../../workbench/report';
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
import { ExplorerIcon, type ExplorerIconName } from './icons';
import { useTerminalFolders } from './terminalFolder';
import './explorer.css';
import { userMessage } from '../../workbench/errors';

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

function setSetting(key: SettingKey, value: unknown): void {
  call(bridge.settings.set(key, value)).catch((error: unknown) => {
    reportError(
      'notices.saveFailed',
      { file: 'settings.json', message: userMessage(error) },
      error,
    );
  });
}

async function showViewMenu(t: ReturnType<typeof useT>): Promise<void> {
  const values = useSettings.getState().values;
  const radio = (id: string, key: Parameters<typeof t>[0], checked: boolean): ContextMenuItem => ({
    id,
    label: t(key),
    type: 'radio',
    checked,
  });
  const check = (id: string, key: Parameters<typeof t>[0], checked: boolean): ContextMenuItem => ({
    id,
    label: t(key),
    type: 'checkbox',
    checked,
  });
  const items: ContextMenuItem[] = [
    radio('sort:name', 'explorer.view.sortName', values['explorer.sort'] === 'name'),
    radio('sort:type', 'explorer.view.sortType', values['explorer.sort'] === 'type'),
    radio('sort:modified', 'explorer.view.sortModified', values['explorer.sort'] === 'modified'),
    { type: 'separator' },
    check('hidden', 'explorer.view.showHidden', values['explorer.showHidden']),
    check('git', 'explorer.view.gitDecorations', values['explorer.gitDecorations']),
    radio('ignored:dim', 'explorer.view.ignoredDim', values['explorer.gitIgnored'] === 'dim'),
    radio('ignored:hide', 'explorer.view.ignoredHide', values['explorer.gitIgnored'] === 'hide'),
    { type: 'separator' },
    check('follow', 'explorer.view.followCwd', values['explorer.followTerminalCwd']),
  ];
  const choice = await call(bridge.menus.popup(items)).catch(() => null);
  if (choice === null) return;
  if (choice.startsWith('sort:')) setSetting('explorer.sort', choice.slice('sort:'.length));
  else if (choice.startsWith('ignored:'))
    setSetting('explorer.gitIgnored', choice.slice('ignored:'.length));
  else if (choice === 'hidden') setSetting('explorer.showHidden', !values['explorer.showHidden']);
  else if (choice === 'git')
    setSetting('explorer.gitDecorations', !values['explorer.gitDecorations']);
  else if (choice === 'follow')
    setSetting('explorer.followTerminalCwd', !values['explorer.followTerminalCwd']);
}

/** Right sidebar: the file explorer of the active workspace. */
export function RightSidebar(): React.JSX.Element {
  const t = useT();
  const width = useWorkspaces((state) => state.rightSidebar.width);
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
                icon="more"
                label={t('explorer.toolbar.more')}
                onClick={() => {
                  void showViewMenu(t);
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
          setRightSidebar({ width: next });
        }}
      />
    </aside>
  );
}
