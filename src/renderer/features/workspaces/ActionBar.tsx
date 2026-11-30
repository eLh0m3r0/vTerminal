/**
 * The action bar at the foot of the workspaces sidebar (docs/DESIGN.md › Actions): the app-level
 * things a daily user should not have to dig out of the keyboard shortcuts — Settings, the
 * command palette, Go to File, Find in Workspace and the light/dark switch. Every button runs a
 * command from the registry (title, shortcut in the tooltip, enabled state); a sidebar too narrow
 * for all of them keeps the first and offers the rest under "…". Hidden by
 * `appearance.actionBar`.
 */
import { formatKeybinding } from '@shared/commands/keybinding';
import { getCommand } from '@shared/commands';
import { IconButton } from '../../components/Button';
import type { IconName } from '../../components/Icon';
import { ToolbarOverflow } from '../../components/ToolbarOverflow';
import { isEnabled, keybindingFor, runCommand } from '../../commands/registry';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';

interface Action {
  readonly command: string;
  readonly icon: IconName;
  /** Goes under "…" first when the sidebar is narrow. */
  readonly secondary?: boolean;
}

function useActions(): readonly Action[] {
  const dark = useSettings((state) => state.theme.kind === 'dark');
  return [
    { command: 'app.openSettings', icon: 'settings' },
    { command: 'palette.commands', icon: 'command' },
    { command: 'search.quickOpen', icon: 'search' },
    { command: 'search.inWorkspace', icon: 'findInFiles', secondary: true },
    { command: 'view.toggleColorScheme', icon: dark ? 'sun' : 'moon', secondary: true },
  ];
}

function ActionButton({
  action,
  rail,
}: {
  readonly action: Action;
  readonly rail?: boolean;
}): React.JSX.Element | null {
  const t = useT();
  const command = getCommand(action.command);
  if (!command) return null;
  const binding = keybindingFor(action.command);
  return (
    <IconButton
      icon={action.icon}
      label={t(command.titleKey, command.titleParams)}
      data-action={action.command}
      {...(action.secondary && !rail ? { 'data-action-overflow': '' } : {})}
      {...(binding ? { shortcut: formatKeybinding(binding) } : {})}
      onClick={() => {
        runCommand(action.command);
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
        {actions.map((action) => (
          <ActionButton key={action.command} action={action} />
        ))}
      </div>
      <ToolbarOverflow
        actions={actions
          .filter((action) => action.secondary)
          .flatMap((action) => {
            const command = getCommand(action.command);
            if (!command) return [];
            return [
              {
                id: action.command,
                label: t(command.titleKey, command.titleParams),
                enabled: isEnabled(command),
                run: () => {
                  runCommand(action.command);
                },
              },
            ];
          })}
      />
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
        .filter((action) => !action.secondary)
        .slice(0, 2)
        .map((action) => (
          <ActionButton key={action.command} action={action} rail />
        ))}
    </>
  );
}
