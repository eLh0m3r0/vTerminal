import type { PaneItemOf } from '@shared/items';
import type { ItemTypeDefinition } from '../../items/registry';
import { bridge, call } from '../../ipc';
import { forgetSession, useSessions } from '../../store/sessions';
import { useSettings } from '../../store/settings';
import { confirmCloseTerminal } from '../../workbench/actions';
import { useT } from '../../i18n';
import { terminalTitle } from '../tabs/tabTitles';
import { logWarning } from '../../workbench/report';
import { disposeController } from './registry';
import { TerminalView } from './TerminalView';

/** "process — folder" while a program runs in the foreground, else just the folder. */
export function useTerminalTitle(item: PaneItemOf<'terminal'>): string {
  const t = useT();
  const info = useSessions((state) => state.infos[item.props.sessionId]);
  // The pane header shows the agent in its own badge next to the title.
  return terminalTitle(t, item, info, undefined);
}

export const terminalItemType: ItemTypeDefinition<'terminal'> = {
  type: 'terminal',
  icon: 'terminal',
  useTitle: useTerminalTitle,
  component: TerminalView,
  beforeClose: (item, force) =>
    confirmCloseTerminal(
      item.props.sessionId,
      force,
      useSettings.getState().values['sessions.confirmCloseRunning'],
    ),
  onClosed: (item) => {
    const { sessionId } = item.props;
    disposeController(sessionId);
    forgetSession(sessionId);
    // Closing a terminal always ends its session (SPEC §5).
    call(bridge.sessions.kill(sessionId)).catch((error: unknown) => {
      logWarning(`ending session ${sessionId} failed`, error);
    });
  },
};
