import { agentDisplayName } from '@shared/agents/names';
import { useT } from '../../i18n';
import { describeAgent } from './labels';
import { useSessionAgent } from './store';
import './agents.css';

/** Agent name + state in a pane header (or the status bar) for a terminal running an agent. */
export function AgentBadge({
  sessionId,
  variant = 'pane',
}: {
  readonly sessionId: string;
  readonly variant?: 'pane' | 'status';
}): React.JSX.Element | null {
  const t = useT();
  const view = useSessionAgent(sessionId);
  if (!view) return null;
  const name = agentDisplayName(view.agent);
  const description = describeAgent(t, view);
  return (
    <span
      className={`agent-badge agent-badge--${variant}`}
      data-agent-state={view.state}
      role="status"
      aria-label={t('agents.badge', { agent: name, state: description })}
      title={view.message ?? description}
    >
      <span className={`agent-dot agent-dot--${view.state}`} aria-hidden="true" />
      <span className="agent-badge__name" aria-hidden="true">
        {name}
      </span>
      <span className="agent-badge__state" aria-hidden="true">
        {description}
      </span>
    </span>
  );
}
