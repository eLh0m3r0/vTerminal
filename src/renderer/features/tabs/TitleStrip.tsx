import { formatKeybinding } from '@shared/commands/keybinding';
import { IconButton } from '../../components/Button';
import { keybindingFor, runCommand } from '../../commands/registry';
import { useT } from '../../i18n';
import { activeWorkspace, useWorkspaces } from '../../store/workspace';
import { PaneActions } from '../panes/PaneActions';

/**
 * Slim window title strip shown instead of the tab bar when the tab bar sits at the bottom or is
 * hidden: it keeps a place to drag the window and clears the traffic lights.
 */
export function TitleStrip(): React.JSX.Element {
  const t = useT();
  const name = useWorkspaces((state) => activeWorkspace(state)?.name ?? null);
  const rightVisible = useWorkspaces((state) => state.rightSidebar.visible);
  const binding = keybindingFor('view.toggleRightSidebar');
  return (
    <div className="title-strip">
      <span className="title-strip__title">{name ?? t('common.appName')}</span>
      <div className="title-strip__end">
        <PaneActions />
        <IconButton
          size="sm"
          icon="sidebarRight"
          data-sidebar-toggle="right"
          label={t('commands.view.toggleRightSidebar')}
          pressed={rightVisible}
          {...(binding ? { shortcut: formatKeybinding(binding) } : {})}
          onClick={() => {
            runCommand('view.toggleRightSidebar');
          }}
        />
      </div>
    </div>
  );
}
