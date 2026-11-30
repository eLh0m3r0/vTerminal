import type { MessageTree } from '../../types';

/** Agent awareness: indicators, attention list, notifications. Agent names are not translated. */
export default {
  /** Agent state after a tab title ("Claude — project · done"). */
  short: {
    working: 'working',
    waiting: 'waiting',
    done: 'done',
  },
  state: {
    idle: 'Idle',
    working: 'Working',
    waiting: 'Waiting for you',
    done: 'Exited',
  },
  reason: {
    quiet: 'Waiting for input',
    bell: 'Rang the bell',
    notification: 'Sent a notification',
    permission: 'Needs permission',
    question: 'Has a question',
    auth: 'Needs you to sign in',
    blocked: 'Blocked',
    turnComplete: 'Finished its turn',
    error: 'Stopped with an error',
  },
  badge: '{agent}: {state}',
  since: '{state} · {time}',
  attention: {
    title: 'Agents',
    open: 'Show agents',
    openWithCount: {
      $plural: {
        one: '{count} agent is waiting for you',
        other: '{count} agents are waiting for you',
      },
    },
    empty: 'No agent is running.',
    emptyHint: 'Start claude, codex or another agent in a terminal and its state shows up here.',
    waiting: 'Needs you',
    working: 'Working',
    finished: 'Recently exited',
    idle: 'Idle',
    location: '{workspace} › {tab}',
    next: 'Next waiting agent',
  },
  noneWaiting: 'No agent is waiting for you.',
  workspaceState: {
    waiting: { $plural: { one: '{count} agent waiting', other: '{count} agents waiting' } },
    working: { $plural: { one: '{count} agent working', other: '{count} agents working' } },
  },
  ago: {
    now: 'just now',
    seconds: '{n} s ago',
    minutes: '{n} min ago',
    hours: '{n} h ago',
  },
  duration: {
    seconds: '{s} s',
    minutes: '{m} min',
    minutesSeconds: '{m} min {s} s',
    hoursMinutes: '{h} h {m} min',
  },
  notify: {
    waitingTitle: '{agent} is waiting for you',
    permissionTitle: '{agent} needs your permission',
    questionTitle: '{agent} has a question',
    authTitle: '{agent} needs you to sign in',
    turnCompleteTitle: '{agent} has finished',
    errorTitle: '{agent} stopped with an error',
    doneTitle: '{agent} exited',
    clickToShow: 'Click to show the session.',
    commandTitle: 'Command finished',
    commandFailedTitle: 'Command failed with exit code {code}',
    commandBody: '{command} ran for {duration}.',
    commandBodyNoName: 'It ran for {duration}.',
    summaryTitle: {
      $plural: {
        one: '{count} session needs your attention',
        other: '{count} sessions need your attention',
      },
    },
    summaryBody: 'Click to show the first one.',
    testTitle: 'Notifications work',
    testBody: 'This is how vTerminal tells you that an agent needs you.',
  },
} as const satisfies MessageTree;
