/** Agent awareness in the renderer: state mirror, commands. Call {@link installAgents} once. */
import { registerCommandHandlers } from '../../commands/registry';
import { pushToast } from '../../store/ui';
import { openAttention } from './AttentionList';
import { revealNextWaiting, revealSession } from './reveal';
import { installAgentsSync } from './store';

export function installAgents(): void {
  installAgentsSync((sessionId) => {
    revealSession(sessionId);
  });
  registerCommandHandlers({
    'agents.nextWaiting': () => {
      if (!revealNextWaiting())
        pushToast({ id: 'agents-none-waiting', level: 'info', key: 'agents.noneWaiting' });
    },
    'agents.showAttention': () => {
      openAttention();
    },
  });
}
