import type { AgentView } from '../../agents/machine';
import * as v from '../../schema';
import { defineService, event, invoke, send } from '../define';

/** Agent state of every session that has (or just had) an agent, keyed by session id. */
export type AgentViews = Readonly<Record<string, AgentView>>;

export const agentsService = defineService(
  'agents',
  {
    views: invoke().returns<AgentViews>(),
    /** The terminal session the user is looking at (active item of the active pane), or null. */
    focus: send(v.nullable(v.id())),
    /** Shows a sample notification (Settings › Agents & notifications). */
    testNotification: invoke().returns<null>(),
    /** Opens macOS System Settings › Notifications. */
    openSystemSettings: invoke().returns<null>(),
  },
  {
    changed: event<[views: AgentViews]>(),
    /** A notification was clicked: show that session's pane. */
    reveal: event<[sessionId: string]>(),
  },
);
