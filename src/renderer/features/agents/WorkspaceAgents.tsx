import { useShallow } from 'zustand/react/shallow';
import type { Workspace } from '@shared/state/schema';
import { useT } from '../../i18n';
import { useAgents, workspaceSessionIds } from './store';
import './agents.css';

/** Aggregated agent state of a workspace for its sidebar row (waiting and working counts). */
export function WorkspaceAgents({
  workspace,
  compact = false,
}: {
  readonly workspace: Workspace;
  readonly compact?: boolean;
}): React.JSX.Element | null {
  const t = useT();
  const ids = workspaceSessionIds(workspace);
  const { waiting, working } = useAgents(
    useShallow((state) => {
      let waitingCount = 0;
      let workingCount = 0;
      for (const id of ids) {
        const view = state.views[id];
        if (view?.state === 'waiting') waitingCount += 1;
        else if (view?.state === 'working') workingCount += 1;
      }
      return { waiting: waitingCount, working: workingCount };
    }),
  );
  if (waiting === 0 && working === 0) return null;
  const state = waiting > 0 ? 'waiting' : 'working';
  const label = [
    waiting > 0 ? t('agents.workspaceState.waiting', { count: waiting }) : null,
    working > 0 ? t('agents.workspaceState.working', { count: working }) : null,
  ]
    .filter((part) => part !== null)
    .join(', ');
  return (
    <span
      className={`workspace-agents${compact ? ' workspace-agents--compact' : ''}`}
      data-agent-state={state}
      role="img"
      aria-label={label}
      title={label}
    >
      <span className={`agent-dot agent-dot--${state}`} aria-hidden="true" />
      {!compact && waiting > 0 && (
        <span className="workspace-agents__count" aria-hidden="true">
          {waiting}
        </span>
      )}
    </span>
  );
}
