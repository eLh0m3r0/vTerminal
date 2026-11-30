import { openFind, useUi, type FindState } from '../../store/ui';
import { useSettings } from '../../store/settings';
import { registerFindHandler } from '../../workbench/find';
import type { FindColors, TerminalController } from './controller';
import { findController } from './registry';

/** Match colours derived from the theme so find highlights follow light/dark. */
export function findColors(): FindColors {
  const { theme } = useSettings.getState();
  return {
    match: theme.terminal.findMatchBackground,
    active: theme.terminal.findActiveMatchBackground,
  };
}

export function runFind(
  controller: TerminalController,
  state: FindState,
  direction: 'next' | 'previous',
  incremental: boolean,
  colors: FindColors,
): void {
  void controller.find(
    state.query,
    { caseSensitive: state.caseSensitive, wholeWord: state.wholeWord, regex: state.regex },
    direction,
    incremental,
    colors,
  );
}

/** Edit › Find in a terminal: the find bar; Find Next/Previous step through its matches. */
export function installTerminalFind(): void {
  registerFindHandler('terminal', ({ action, item }) => {
    if (item.type !== 'terminal' || action === 'replace') return;
    const state = useUi.getState().finds[item.id];
    const controller = findController(item.props.sessionId);
    if (action === 'find' || !state?.query || !controller) {
      openFind(item.id);
      return;
    }
    runFind(controller, state, action, false, findColors());
  });
}
