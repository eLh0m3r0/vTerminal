import { DEFAULT_AGENT_NAMES } from '../../agents/names';
import * as v from '../../schema';
import { setting } from '../define';

const processName = v.string({ min: 1, max: 64, pattern: /^[^/\s]+$/ });

export const agentSettings = {
  /** Track AI agent sessions (state dots, attention list, Dock badge, notifications). */
  'agents.enabled': setting(v.boolean(), true),
  /** Foreground process names treated as agents. */
  'agents.processNames': setting(v.array(processName, { max: 50 }), [...DEFAULT_AGENT_NAMES]),
  /** Seconds of quiet after working until an agent counts as waiting for input. */
  'agents.waitingAfterSeconds': setting(v.number({ int: true, min: 2, max: 120 }), 5),
  /** Show the number of waiting agents on the Dock icon. */
  'agents.dockBadge': setting(v.boolean(), true),
  /** How a pane whose agent waits for input is marked on top of its state dot (none by default). */
  'agents.paneHighlight': setting(v.oneOf(['none', 'line', 'border']), 'none'),
  'notifications.enabled': setting(v.boolean(), true),
  'notifications.agentWaiting': setting(v.boolean(), true),
  'notifications.agentDone': setting(v.boolean(), true),
  'notifications.commandFinished': setting(v.boolean(), true),
  /** A command must run at least this many seconds to be announced when it finishes. */
  'notifications.commandMinSeconds': setting(v.number({ int: true, min: 5, max: 3600 }), 30),
  'notifications.sound': setting(v.boolean(), false),
};
