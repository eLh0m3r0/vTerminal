import type { AgentReason, AgentView } from '@shared/agents/machine';
import type { MessageKey, Translate } from '@shared/i18n';

const STATE_KEYS: Readonly<Record<AgentView['state'], MessageKey>> = {
  idle: 'agents.state.idle',
  working: 'agents.state.working',
  waiting: 'agents.state.waiting',
  done: 'agents.state.done',
};

const REASON_KEYS: Readonly<Record<AgentReason, MessageKey>> = {
  quiet: 'agents.reason.quiet',
  bell: 'agents.reason.bell',
  notification: 'agents.reason.notification',
  permission: 'agents.reason.permission',
  question: 'agents.reason.question',
  auth: 'agents.reason.auth',
  blocked: 'agents.reason.blocked',
  'turn-complete': 'agents.reason.turnComplete',
  error: 'agents.reason.error',
};

export function stateLabel(t: Translate, state: AgentView['state']): string {
  return t(STATE_KEYS[state]);
}

/** The most specific description: the reason a waiting agent waits, else its state. */
export function describeAgent(t: Translate, view: AgentView): string {
  if (view.state === 'waiting' && view.reason) return t(REASON_KEYS[view.reason]);
  return stateLabel(t, view.state);
}

/** "2 min ago" style relative time. */
export function sinceLabel(t: Translate, since: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - since) / 1000));
  if (seconds < 5) return t('agents.ago.now');
  if (seconds < 60) return t('agents.ago.seconds', { n: seconds });
  if (seconds < 3600) return t('agents.ago.minutes', { n: Math.floor(seconds / 60) });
  return t('agents.ago.hours', { n: Math.floor(seconds / 3600) });
}
