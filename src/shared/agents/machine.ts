/**
 * Agent awareness state machine (SPEC §4.1, §14 P0). Pure and clock-free: every event carries its
 * time, and {@link nextDeadline} tells the driver when to deliver a `tick` (a one-shot timer, never
 * polling). Fed by the daemon's session events, so it works for terminals nobody looks at.
 *
 * Sources, strongest first:
 *  1. Program Status Protocol (OSC 7501) — the agent says what it is doing. While it speaks, the
 *     heuristics below are ignored.
 *  2. Explicit attention signals — bell, OSC 9 / 777 / 99 notifications, ConEmu progress.
 *  3. Activity heuristics — sustained output that is not the echo of the user's own typing means
 *     working; working followed by quiet means waiting for input.
 *
 * Indicators must never flicker and must never claim "done" falsely: working needs sustained
 * output, protocol states must hold briefly before they are shown, and done needs proof (the
 * session exited, the shell reported the command finished, or the agent left the foreground for
 * a while). A failed foreground lookup is "unknown", not "gone".
 */
import { agentFromApp, matchAgent } from './names';
import type { TerminalSignal } from './signals';

export type AgentState = 'none' | 'idle' | 'working' | 'waiting' | 'done';

/** Why an agent is waiting (absent for other states). */
export type AgentReason =
  | 'quiet'
  | 'bell'
  | 'notification'
  | 'permission'
  | 'question'
  | 'auth'
  | 'blocked'
  | 'turn-complete'
  | 'error';

export interface AgentConfig {
  readonly agentNames: readonly string[];
  /** Quiet this long after working → waiting for input. */
  readonly waitingAfterMs: number;
}

export const AGENT_TIMING = {
  /** Output this soon after the user typed (or resized) is the terminal echoing it. */
  echoWindowMs: 800,
  /** Output sustained this long (not echo) → working. */
  workingConfirmMs: 900,
  /** A working candidate is dropped when output pauses longer than this. */
  workingWindowMs: 2500,
  /** Right after an agent starts it draws its UI; that is not work. */
  startupGraceMs: 3000,
  /** The agent must be gone from the foreground this long before it counts as done. */
  doneAfterMs: 1500,
  /** Same, while it speaks the status protocol (it says "clear" itself when it quits). */
  protocolDoneAfterMs: 5000,
  /** Status-protocol states must hold this long before they are shown. */
  protocolSettleMs: 400,
} as const;

interface Pending {
  readonly state: AgentState;
  readonly reason: AgentReason | null;
  readonly message: string | null;
  readonly at: number;
}

export interface AgentSession {
  /** Canonical agent name ("claude", "codex", …) while one is detected. */
  readonly agent: string | null;
  readonly state: AgentState;
  readonly reason: AgentReason | null;
  /** Text the agent supplied (status message or notification body). */
  readonly message: string | null;
  /** When the shown state began. */
  readonly since: number;
  /** The agent speaks the Program Status Protocol. */
  readonly protocol: boolean;
  readonly detectedAt: number;
  /**
   * The terminal reports its foreground process. False for SSH terminals (the local process is
   * `ssh`): there an agent is only known from in-band signals, and the protocol's `clear` is
   * the only proof that it ended.
   */
  readonly foregroundKnown: boolean;
  readonly lastOutputAt: number;
  readonly lastInputAt: number;
  readonly candidateSince: number | null;
  readonly lostAt: number | null;
  /**
   * The agent was stopped (^Z: the shell reported a stopped job): it still exists, so it leaving
   * the foreground is not "gone" and the shell's output is not its work, until it is in front
   * again (fg).
   */
  readonly suspended: boolean;
  readonly pending: Pending | null;
}

export type AgentEvent =
  | { readonly type: 'foreground'; readonly name: string | null; readonly at: number }
  | { readonly type: 'output'; readonly at: number }
  | { readonly type: 'input'; readonly at: number }
  | { readonly type: 'bell'; readonly at: number }
  | {
      readonly type: 'signal';
      readonly signal: TerminalSignal;
      readonly at: number;
      /**
       * With `command-finished` while an agent is active: what became of the agent's process
       * (looked up by the driver). Absent: unknown — the exit status alone decides.
       */
      readonly process?: AgentProcessState;
    }
  | { readonly type: 'exit'; readonly at: number }
  /** The user looked at the session (its pane was focused in the focused window). */
  | { readonly type: 'seen'; readonly at: number }
  | { readonly type: 'tick'; readonly at: number };

export function initialAgentSession(at: number): AgentSession {
  return {
    agent: null,
    state: 'none',
    reason: null,
    message: null,
    since: at,
    protocol: false,
    detectedAt: at,
    foregroundKnown: false,
    lastOutputAt: Number.NEGATIVE_INFINITY,
    lastInputAt: Number.NEGATIVE_INFINITY,
    candidateSince: null,
    lostAt: null,
    suspended: false,
    pending: null,
  };
}

/**
 * Exit statuses a shell reports for a job that was stopped, not ended: 128 + SIGSTOP, SIGTSTP,
 * SIGTTIN, SIGTTOU (macOS numbers 17, 18, 21, 22).
 */
const STOPPED_STATUSES: ReadonlySet<number> = new Set([145, 146, 149, 150]);

/** What became of an agent's process when its shell reported the command finished. */
export type AgentProcessState = 'running' | 'stopped' | 'gone';

const active = (s: AgentSession): boolean =>
  s.agent !== null && s.state !== 'none' && s.state !== 'done';

function show(
  s: AgentSession,
  state: AgentState,
  reason: AgentReason | null,
  message: string | null,
  at: number,
): AgentSession {
  const changed = s.state !== state || s.reason !== reason;
  return {
    ...s,
    state,
    reason,
    message,
    since: changed ? at : s.since,
    pending: null,
    candidateSince: state === 'working' ? null : s.candidateSince,
  };
}

function detected(s: AgentSession, agent: string, at: number): AgentSession {
  return {
    ...s,
    agent,
    state: 'idle',
    reason: null,
    message: null,
    since: at,
    protocol: false,
    detectedAt: at,
    candidateSince: null,
    lostAt: null,
    suspended: false,
    pending: null,
  };
}

function finished(s: AgentSession, at: number): AgentSession {
  return { ...show(s, 'done', null, null, at), protocol: false, lostAt: null, suspended: false };
}

const BLOCKED_REASONS: Readonly<Record<string, AgentReason>> = {
  permission: 'permission',
  question: 'question',
  auth: 'auth',
};

function onStatus(
  s: AgentSession,
  signal: Extract<TerminalSignal, { kind: 'status' }>,
  at: number,
): AgentSession {
  // Sub-task statuses (background agents of the agent) do not describe the session itself.
  if (signal.subId !== undefined) return s;
  if (signal.state === 'clear') {
    // Without a foreground to watch, the agent saying goodbye is the end (local terminals wait
    // for it to leave the foreground instead).
    if (!s.foregroundKnown && active(s) && s.protocol)
      return finished({ ...s, pending: null, lastOutputAt: at }, at);
    return { ...s, protocol: false, pending: null, lastOutputAt: at };
  }
  let next = s;
  if (!active(s)) {
    const agent = s.agent ?? agentFromApp(signal.app);
    if (agent === null) return s;
    next = detected(s, agent, at);
  }
  const message = signal.message ?? null;
  const [state, reason]: [AgentState, AgentReason | null] =
    signal.state === 'working'
      ? ['working', null]
      : signal.state === 'blocked'
        ? ['waiting', BLOCKED_REASONS[signal.reason ?? ''] ?? 'blocked']
        : signal.state === 'done'
          ? ['waiting', 'turn-complete']
          : signal.state === 'error'
            ? ['waiting', 'error']
            : ['idle', null];
  next = { ...next, protocol: true, lostAt: null };
  if (next.state === state && next.reason === reason) return { ...next, message, pending: null };
  return { ...next, pending: { state, reason, message, at } };
}

function onSignal(
  s: AgentSession,
  signal: TerminalSignal,
  at: number,
  process?: AgentProcessState,
): AgentSession {
  switch (signal.kind) {
    case 'status':
      return onStatus(s, signal, at);
    case 'notify':
      if (!active(s) || s.protocol) return s;
      return show(s, 'waiting', 'notification', signal.body ?? signal.title ?? null, at);
    case 'progress':
      if (!active(s) || s.protocol) return s;
      if (signal.state === 'busy' || signal.state === 'set')
        return { ...show(s, 'working', null, null, at), lastOutputAt: at };
      return signal.state === 'paused' ? s : { ...s, lastOutputAt: at };
    case 'command-finished':
      // While the agent is stopped, the commands the user runs at the prompt (bg, ls) end, not it.
      if (!active(s) || s.suspended) return s;
      // The shell is back at its prompt; the agent's process says whether it ended. Stopped
      // (^Z) or still running (backgrounded): not done — whatever the shell reported (fish
      // reports 0 after ^Z). Without a lookup, a stop status (128 + SIGTSTP/…) says stopped.
      if (
        process === 'stopped' ||
        process === 'running' ||
        (process === undefined && signal.exitCode !== null && STOPPED_STATUSES.has(signal.exitCode))
      ) {
        return {
          ...show(s, 'idle', null, null, at),
          suspended: true,
          lostAt: null,
          candidateSince: null,
        };
      }
      // The shell is back at its prompt: whatever ran in the foreground has ended.
      return finished(s, at);
    case 'command-executed':
      return s;
  }
}

function onOutput(s: AgentSession, at: number): AgentSession {
  const previousOutput = s.lastOutputAt;
  const next = { ...s, lastOutputAt: at };
  if (!active(s) || s.suspended || s.protocol || s.state === 'working') return next;
  if (at - s.lastInputAt < AGENT_TIMING.echoWindowMs) return next;
  if (at - s.detectedAt < AGENT_TIMING.startupGraceMs) return next;
  if (s.candidateSince === null || at - previousOutput > AGENT_TIMING.workingWindowMs)
    return { ...next, candidateSince: at };
  if (at - s.candidateSince >= AGENT_TIMING.workingConfirmMs)
    return show(next, 'working', null, null, at);
  return next;
}

function doneAfter(s: AgentSession): number {
  return s.protocol ? AGENT_TIMING.protocolDoneAfterMs : AGENT_TIMING.doneAfterMs;
}

function onTick(s: AgentSession, at: number, config: AgentConfig): AgentSession {
  let next = s;
  if (next.pending && at >= next.pending.at + AGENT_TIMING.protocolSettleMs) {
    const { state, reason, message } = next.pending;
    next = show(next, state, reason, message, next.pending.at);
  }
  if (next.lostAt !== null && at - next.lostAt >= doneAfter(next)) return finished(next, at);
  if (
    next.state === 'working' &&
    !next.protocol &&
    at - next.lastOutputAt >= config.waitingAfterMs
  ) {
    next = show(next, 'waiting', 'quiet', null, at);
  }
  return next;
}

export function stepAgent(s: AgentSession, event: AgentEvent, config: AgentConfig): AgentSession {
  switch (event.type) {
    case 'foreground': {
      if (event.name !== null && !s.foregroundKnown) s = { ...s, foregroundKnown: true };
      const agent = matchAgent(event.name, config.agentNames);
      if (agent !== null) {
        if (!active(s)) return detected(s, agent, event.at);
        if (s.lostAt === null && s.agent === agent && !s.suspended) return s;
        return { ...s, agent, lostAt: null, suspended: false };
      }
      // null = the lookup failed: unknown, not gone. A stopped agent is not gone either.
      if (event.name === null || !active(s) || s.suspended || s.lostAt !== null) return s;
      return { ...s, lostAt: event.at };
    }
    case 'output':
      return onOutput(s, event.at);
    case 'input':
      return { ...s, lastInputAt: event.at };
    case 'bell':
      if (!active(s) || s.protocol || event.at - s.lastInputAt < AGENT_TIMING.echoWindowMs)
        return s;
      return show(s, 'waiting', 'bell', null, event.at);
    case 'signal':
      return onSignal(s, event.signal, event.at, event.process);
    case 'exit':
      return active(s) ? finished(s, event.at) : { ...s, protocol: false };
    case 'seen':
      return s.state === 'done' ? { ...show(s, 'none', null, null, event.at), agent: null } : s;
    case 'tick':
      return onTick(s, event.at, config);
  }
}

/** When the driver must deliver the next `tick`, or null when nothing is time-dependent. */
export function nextDeadline(s: AgentSession, config: AgentConfig): number | null {
  const deadlines: number[] = [];
  if (s.pending) deadlines.push(s.pending.at + AGENT_TIMING.protocolSettleMs);
  if (s.lostAt !== null) deadlines.push(s.lostAt + doneAfter(s));
  if (s.state === 'working' && !s.protocol) deadlines.push(s.lastOutputAt + config.waitingAfterMs);
  return deadlines.length > 0 ? Math.min(...deadlines) : null;
}

/** What the UI shows for a session (the machine's public face). */
export interface AgentView {
  readonly agent: string;
  readonly state: Exclude<AgentState, 'none'>;
  readonly reason: AgentReason | null;
  readonly message: string | null;
  readonly since: number;
  readonly protocol: boolean;
}

export function agentView(s: AgentSession): AgentView | null {
  if (s.agent === null || s.state === 'none') return null;
  return {
    agent: s.agent,
    state: s.state,
    reason: s.reason,
    message: s.message,
    since: s.since,
    protocol: s.protocol,
  };
}
