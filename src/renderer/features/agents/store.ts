/**
 * Renderer view of agent awareness. The state machines run in main (they must keep working for
 * background sessions and drive notifications and the Dock badge); this store mirrors their views
 * and tells main which session the user is looking at.
 */
import { create } from 'zustand';
import type { AgentView } from '@shared/agents/machine';
import type { AgentViews } from '@shared/ipc/services/agents';
import { findPane } from '@shared/layout';
import type { Tab, Workspace } from '@shared/state/schema';
import { bridge, call } from '../../ipc';
import { activeTab, terminalItems, useWorkspaces } from '../../store/workspace';
import { logWarning } from '../../workbench/report';

interface AgentsState {
  readonly views: AgentViews;
}

export const useAgents = create<AgentsState>(() => ({ views: {} }));

export function setAgentViews(views: AgentViews): void {
  useAgents.setState({ views });
}

export function useSessionAgent(sessionId: string | null | undefined): AgentView | undefined {
  return useAgents((state) => (sessionId ? state.views[sessionId] : undefined));
}

export function sessionIdsOf(tab: Tab): string[] {
  return terminalItems(tab).flatMap((item) =>
    item.type === 'terminal' ? [item.props.sessionId] : [],
  );
}

export type AggregateState = 'waiting' | 'working' | 'done' | 'idle' | null;

/** Most urgent agent state among sessions: waiting > working > done > idle. */
export function aggregate(views: AgentViews, sessionIds: readonly string[]): AggregateState {
  let best: AggregateState = null;
  const rank: Record<NonNullable<AggregateState>, number> = {
    waiting: 4,
    working: 3,
    done: 2,
    idle: 1,
  };
  for (const id of sessionIds) {
    const state = views[id]?.state;
    if (state && (best === null || rank[state] > rank[best])) best = state;
  }
  return best;
}

export function workspaceSessionIds(workspace: Workspace): string[] {
  return workspace.tabs.flatMap(sessionIdsOf);
}

/** Session id of the terminal the user is looking at (active item of the active pane). */
export function focusedSessionId(): string | null {
  const location = activeTab();
  if (!location) return null;
  const pane = findPane(location.tab.layout, location.tab.activePaneId);
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  return item?.type === 'terminal' ? item.props.sessionId : null;
}

/** Mirrors main's views and reports the focused session. Call once at startup. */
export function installAgentsSync(reveal: (sessionId: string) => void): void {
  bridge.agents.on('changed', setAgentViews);
  bridge.agents.on('reveal', reveal);
  call(bridge.agents.views()).then(setAgentViews, (error: unknown) => {
    logWarning('loading agent states failed', error);
  });
  let reported: string | null | undefined;
  const report = (): void => {
    const id = focusedSessionId();
    if (id === reported) return;
    reported = id;
    bridge.agents.focus(id);
  };
  report();
  useWorkspaces.subscribe(report);
}
