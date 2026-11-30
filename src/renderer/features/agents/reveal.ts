/** Bringing an agent session into view (notification click, attention list, "next waiting"). */
import type { AgentView } from '@shared/agents/machine';
import { allItems, findItem } from '@shared/layout';
import type { Tab, Workspace } from '@shared/state/schema';
import {
  activateItem,
  focusPane,
  selectTab,
  selectWorkspace,
  useWorkspaces,
} from '../../store/workspace';
import { findController } from '../terminal/registry';
import { focusedSessionId, useAgents } from './store';

export interface SessionLocation {
  readonly workspace: Workspace;
  readonly tab: Tab;
  readonly paneId: string;
  readonly itemId: string;
}

export function locateSession(sessionId: string): SessionLocation | null {
  for (const workspace of useWorkspaces.getState().workspaces) {
    for (const tab of workspace.tabs) {
      for (const item of allItems(tab.layout)) {
        if (item.type !== 'terminal' || item.props.sessionId !== sessionId) continue;
        const found = findItem(tab.layout, item.id);
        if (found) return { workspace, tab, paneId: found.pane.id, itemId: item.id };
      }
    }
  }
  return null;
}

/** Selects the workspace, tab, pane and item of a session and focuses its terminal. */
export function revealSession(sessionId: string): boolean {
  const location = locateSession(sessionId);
  if (!location) return false;
  selectWorkspace(location.workspace.id);
  selectTab(location.tab.id);
  focusPane(location.tab.id, location.paneId);
  activateItem(location.tab.id, location.paneId, location.itemId);
  // The terminal mounts (or re-shows) on the next frame.
  requestAnimationFrame(() => {
    findController(sessionId)?.focus();
  });
  return true;
}

export interface LocatedAgent {
  readonly sessionId: string;
  readonly view: AgentView;
  readonly location: SessionLocation;
}

/** Every agent session that is part of a layout, longest in its state first. */
export function locatedAgents(): LocatedAgent[] {
  const result: LocatedAgent[] = [];
  for (const [sessionId, view] of Object.entries(useAgents.getState().views)) {
    const location = locateSession(sessionId);
    if (location) result.push({ sessionId, view, location });
  }
  return result.sort((a, b) => a.view.since - b.view.since);
}

/**
 * Cycles through the sessions waiting for input: from the focused one to the next, otherwise the
 * one waiting longest. Returns false when none is waiting.
 */
export function revealNextWaiting(): boolean {
  const waiting = locatedAgents().filter((agent) => agent.view.state === 'waiting');
  if (waiting.length === 0) return false;
  const current = focusedSessionId();
  const index = waiting.findIndex((agent) => agent.sessionId === current);
  const next = waiting[(index + 1) % waiting.length] ?? waiting[0];
  return next ? revealSession(next.sessionId) : false;
}
