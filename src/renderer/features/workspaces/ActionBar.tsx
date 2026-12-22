/**
 * The action bar at the foot of the workspaces sidebar (docs/DESIGN.md › Actions): the app-level
 * things a daily user should not have to dig out of the keyboard shortcuts — Settings, the
 * command palette, Go to File, Find in Workspace, Saved Commands and the light/dark switch. Every
 * button but Saved Commands runs a command from the registry (title, shortcut in the tooltip,
 * enabled state); Saved Commands opens the new-tab button's menu (SPEC §4.2). All of them are always
 * shown: the sidebar's minimum width grows with the interface size so they fit
 * (`leftSidebarMinWidth`, ACTION_BAR_BUTTONS). Hidden by `appearance.actionBar`.
 */
import { formatKeybinding } from '@shared/commands/keybinding';
import { getCommand } from '@shared/commands';
import { IconButton } from '../../components/Button';
import type { IconName } from '../../components/Icon';
import { keybindingFor, runCommand } from '../../commands/registry';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { showSavedCommandsMenu } from '../savedCommands';

interface Action {
  readonly command: string;
  readonly icon: IconName;
  /** Also shown in the collapsed rail. */
  readonly rail?: boolean;
  /** Set apart at the end of the bar (after Saved Commands). */
  readonly end?: boolean;
}

function useActions(): readonly Action[] {
  const dark = useSettings((state) => state.theme.kind === 'dark');
  return [
    { command: 'app.openSettings', icon: 'settings', rail: true },
    { command: 'palette.commands', icon: 'command', rail: true },
    { command: 'search.quickOpen', icon: 'search' },
    { command: 'search.inWorkspace', icon: 'findInFiles' },
    { command: 'view.toggleColorScheme', icon: dark ? 'sun' : 'moon', end: true },
  ];
}

function ActionButton({ action }: { readonly action: Action }): React.JSX.Element | null {
  const t = useT();
  const command = getCommand(action.command);
  if (!command) return null;
  const binding = keybindingFor(action.command);
  return (
    <IconButton
      icon={action.icon}
      label={t(command.titleKey, command.titleParams)}
      data-action={action.command}
      {...(binding ? { shortcut: formatKeybinding(binding) } : {})}
      onClick={() => {
        runCommand(action.command);
      }}
    />
  );
}

/**
 * Saved Commands: the same menu as the tab bar's chevron (the commands in scope, Save, Manage),
 * always shown. Like every popup menu it opens at the pointer, i.e. at this button.
 */
function SavedCommandsButton(): React.JSX.Element {
  const t = useT();
  const binding = keybindingFor('savedCommands.manage');
  return (
    <IconButton
      icon="play"
      label={t('savedCommands.menuLabel')}
      data-action="savedCommands.menu"
      {...(binding ? { shortcut: formatKeybinding(binding) } : {})}
      onClick={() => {
        showSavedCommandsMenu();
      }}
    />
  );
}

/** The bar under the workspace list. */
export function ActionBar(): React.JSX.Element | null {
  const t = useT();
  const shown = useSettings((state) => state.values['appearance.actionBar']);
  const actions = useActions();
  if (!shown) return null;
  return (
    <div className="action-bar" role="toolbar" aria-label={t('workspaces.actionBar')}>
      <div className="action-bar__buttons">
        {actions
          .filter((action) => !action.end)
          .map((action) => (
            <ActionButton key={action.command} action={action} />
          ))}
        <SavedCommandsButton />
        {actions
          .filter((action) => action.end)
          .map((action) => (
            <ActionButton key={action.command} action={action} />
          ))}
      </div>
    </div>
  );
}

/** The same actions in the collapsed rail: the two that matter most. */
export function RailActions(): React.JSX.Element | null {
  const shown = useSettings((state) => state.values['appearance.actionBar']);
  const actions = useActions();
  if (!shown) return null;
  return (
    <>
      {actions
        .filter((action) => action.rail)
        .map((action) => (
          <ActionButton key={action.command} action={action} />
        ))}
    </>
  );
}
