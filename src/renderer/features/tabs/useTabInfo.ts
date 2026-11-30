import type { MessageKey, Translate } from '@shared/i18n';
import type { Tab } from '@shared/state/schema';
import { useSessions } from '../../store/sessions';
import { terminalItems } from '../../store/workspace';
import { aggregate, useAgents } from '../agents/store';

export type TabStatus = 'waiting' | 'working' | 'done' | 'bell' | 'unread' | null;

/** Aggregated attention state of a tab's terminals: agent states first, then bell / unread. */
export function useTabStatus(tab: Tab): TabStatus {
  const ids = terminalItems(tab).flatMap((item) =>
    item.type === 'terminal' ? [item.props.sessionId] : [],
  );
  const agent = useAgents((state) => aggregate(state.views, ids));
  const marks = useSessions((state) => {
    if (ids.some((id) => state.bell[id])) return 'bell';
    if (ids.some((id) => state.unread[id])) return 'unread';
    return null;
  });
  return agent === 'waiting' || agent === 'working' || agent === 'done' ? agent : marks;
}

const STATUS_LABELS: Readonly<Record<NonNullable<TabStatus>, MessageKey>> = {
  waiting: 'agents.state.waiting',
  working: 'agents.state.working',
  done: 'agents.state.done',
  bell: 'tabs.bell',
  unread: 'tabs.unread',
};

export function tabStatusLabel(t: Translate, status: NonNullable<TabStatus>): string {
  return t(STATUS_LABELS[status]);
}
