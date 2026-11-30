/**
 * Main-process driver of the agent state machine (@shared/agents/machine): one machine per
 * session, fed by the daemon's events for every session (shown or not) and by the user's input,
 * with one-shot timers at the machine's deadlines (nothing runs while all sessions are at rest).
 * Publishes the views to the renderer, keeps the Dock badge and decides which state transitions
 * deserve a notification.
 */
import {
  agentView,
  initialAgentSession,
  nextDeadline,
  stepAgent,
  type AgentConfig,
  type AgentEvent,
  type AgentProcessState,
  type AgentSession,
  type AgentView,
} from '@shared/agents/machine';
import { isInterpreter } from '@shared/agents/names';
import type { TerminalSignal } from '@shared/agents/signals';
import type { AgentViews } from '@shared/ipc/services/agents';
import type { SessionInfo } from '@shared/protocol/messages';

export interface AgentSettings extends AgentConfig {
  readonly enabled: boolean;
  readonly commandMinMs: number;
}

export type AgentNotice =
  | { readonly kind: 'agent-waiting'; readonly sessionId: string; readonly view: AgentView }
  | { readonly kind: 'agent-done'; readonly sessionId: string; readonly view: AgentView }
  | {
      readonly kind: 'command-finished';
      readonly sessionId: string;
      readonly command: string | null;
      readonly exitCode: number | null;
      readonly durationMs: number;
    };

export interface AgentServiceDeps {
  readonly settings: () => AgentSettings;
  readonly now?: () => number;
  /**
   * For interpreter foregrounds (node, python, …): the names of the processes in the terminal's
   * foreground group, so `node …/bin/codex` is recognised as codex.
   */
  readonly foregroundGroupNames: (info: SessionInfo) => Promise<string[]>;
  /**
   * When the shell reports a command finished while an agent is active: whether the agent's
   * process is still there (stopped or running) or gone; null when it cannot be told.
   */
  readonly agentProcessState?: (
    info: SessionInfo,
    agentNames: readonly string[],
  ) => Promise<AgentProcessState | null>;
  readonly onViews: (views: AgentViews) => void;
  readonly onNotice: (notice: AgentNotice) => void;
  /** Whether the user is looking at this session right now (focused pane in a focused window). */
  readonly isWatched: (sessionId: string) => boolean;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
  readonly clearTimer?: (handle: unknown) => void;
  readonly logWarning?: (message: string, error: unknown) => void;
}

interface Entry {
  machine: AgentSession;
  timer: unknown;
  /** Raw foreground as last reported (to detect changes). */
  foreground: string | null;
  lastInfo: SessionInfo | null;
  resolving: number;
  commandStartedAt: number | null;
  commandName: string | null;
  shell: string | null;
}

const viewKey = (view: AgentView | null): string =>
  view ? `${view.agent}|${view.state}|${view.reason ?? ''}|${view.message ?? ''}` : '';

export class AgentService {
  private readonly entries = new Map<string, Entry>();
  private views: Record<string, AgentView> = {};
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (handle: unknown) => void;

  constructor(private readonly deps: AgentServiceDeps) {
    this.now = deps.now ?? Date.now;
    this.setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer =
      deps.clearTimer ??
      ((handle) => {
        clearTimeout(handle as NodeJS.Timeout);
      });
  }

  currentViews(): AgentViews {
    return this.views;
  }

  waitingCount(): number {
    return Object.values(this.views).filter((view) => view.state === 'waiting').length;
  }

  private entry(id: string): Entry {
    let entry = this.entries.get(id);
    if (!entry) {
      entry = {
        machine: initialAgentSession(this.now()),
        timer: null,
        foreground: null,
        lastInfo: null,
        resolving: 0,
        commandStartedAt: null,
        commandName: null,
        shell: null,
      };
      this.entries.set(id, entry);
    }
    return entry;
  }

  private feed(id: string, event: AgentEvent): void {
    const settings = this.deps.settings();
    if (!settings.enabled) return;
    const entry = this.entry(id);
    const before = agentView(entry.machine);
    entry.machine = stepAgent(entry.machine, event, settings);
    this.schedule(id, entry, settings);
    this.publish(id, before, agentView(entry.machine));
  }

  private schedule(id: string, entry: Entry, settings: AgentConfig): void {
    if (entry.timer !== null) this.clearTimer(entry.timer);
    entry.timer = null;
    const deadline = nextDeadline(entry.machine, settings);
    if (deadline === null) return;
    entry.timer = this.setTimer(
      () => {
        entry.timer = null;
        this.feed(id, { type: 'tick', at: Math.max(this.now(), deadline) });
      },
      Math.max(0, deadline - this.now()),
    );
  }

  private publish(id: string, before: AgentView | null, after: AgentView | null): void {
    if (viewKey(before) === viewKey(after)) {
      if (after && before?.since !== after.since) this.views = { ...this.views, [id]: after };
      return;
    }
    const { [id]: _previous, ...rest } = this.views;
    this.views = after ? { ...rest, [id]: after } : rest;
    this.deps.onViews(this.views);
    this.maybeNotify(id, before, after);
  }

  private maybeNotify(id: string, before: AgentView | null, after: AgentView | null): void {
    if (!after || this.deps.isWatched(id)) return;
    if (after.state === 'waiting' && before?.state !== 'waiting' && before !== null)
      this.deps.onNotice({ kind: 'agent-waiting', sessionId: id, view: after });
    else if (after.state === 'done' && before !== null && before.state !== 'done')
      this.deps.onNotice({ kind: 'agent-done', sessionId: id, view: after });
  }

  // --- inputs -------------------------------------------------------------------------------

  info(reported: SessionInfo): void {
    // The daemon reports no foreground (undefined/empty) for a process that just exited.
    const foreground =
      typeof reported.foreground === 'string' && reported.foreground !== ''
        ? reported.foreground
        : null;
    const info: SessionInfo = { ...reported, foreground };
    const entry = this.entry(info.id);
    entry.lastInfo = info;
    entry.shell = info.file.slice(info.file.lastIndexOf('/') + 1);
    if (
      entry.commandStartedAt !== null &&
      info.foreground !== null &&
      !this.isShell(entry, info.foreground)
    )
      entry.commandName ??= info.foreground;
    if (info.foreground !== entry.foreground) this.applyForeground(entry, info);
  }

  private applyForeground(entry: Entry, info: SessionInfo): void {
    entry.foreground = info.foreground;
    if (info.foreground !== null && isInterpreter(info.foreground)) {
      void this.resolveInterpreter(info, entry);
      return;
    }
    this.feed(info.id, { type: 'foreground', name: info.foreground, at: this.now() });
  }

  private isShell(entry: Entry, name: string): boolean {
    return name === entry.shell || name === `-${entry.shell ?? ''}`;
  }

  private async resolveInterpreter(info: SessionInfo, entry: Entry): Promise<void> {
    const ticket = ++entry.resolving;
    const { agentNames } = this.deps.settings();
    let name: string = info.foreground ?? '';
    try {
      const names = await this.deps.foregroundGroupNames(info);
      const agent = names.find((candidate) =>
        agentNames.some(
          (wanted) => candidate.replace(/^.*\//, '').toLowerCase() === wanted.toLowerCase(),
        ),
      );
      if (agent) name = agent;
    } catch (error) {
      this.deps.logWarning?.('foreground group lookup failed', error);
    }
    // A newer foreground report superseded this lookup.
    if (ticket !== entry.resolving || entry.foreground !== info.foreground) return;
    this.feed(info.id, { type: 'foreground', name, at: this.now() });
  }

  activity(id: string): void {
    this.feed(id, { type: 'output', at: this.now() });
  }

  bell(id: string): void {
    this.feed(id, { type: 'bell', at: this.now() });
  }

  /** The user typed into, pasted into or resized the session. */
  input(id: string): void {
    this.feed(id, { type: 'input', at: this.now() });
  }

  signal(id: string, signal: TerminalSignal): void {
    const entry = this.entry(id);
    const at = this.now();
    if (signal.kind === 'command-executed') {
      entry.commandStartedAt = at;
      entry.commandName = null;
    } else if (signal.kind === 'command-finished') {
      this.commandFinished(id, entry, signal.exitCode, at);
      const { machine } = entry;
      const lookup = this.deps.agentProcessState;
      if (lookup && entry.lastInfo && machine.agent !== null && machine.state !== 'done') {
        // Done is decided by the agent's process, not by the shell's report alone: fish reports
        // 0 after ^Z, and a backgrounded agent is still running.
        const info = entry.lastInfo;
        void lookup(info, this.deps.settings().agentNames).then(
          (process) => {
            if (this.entries.get(id) !== entry) return;
            this.feed(id, { type: 'signal', signal, at, ...(process ? { process } : {}) });
          },
          (error: unknown) => {
            this.deps.logWarning?.('agent process lookup failed', error);
            if (this.entries.get(id) === entry) this.feed(id, { type: 'signal', signal, at });
          },
        );
        return;
      }
    }
    this.feed(id, { type: 'signal', signal, at });
  }

  private commandFinished(id: string, entry: Entry, exitCode: number | null, at: number): void {
    const started = entry.commandStartedAt;
    entry.commandStartedAt = null;
    const command = entry.commandName;
    entry.commandName = null;
    if (started === null) return;
    const settings = this.deps.settings();
    const durationMs = at - started;
    // An agent session ending is announced as "agent done", not as a finished command.
    if (!settings.enabled || durationMs < settings.commandMinMs || entry.machine.agent !== null)
      return;
    if (this.deps.isWatched(id)) return;
    this.deps.onNotice({ kind: 'command-finished', sessionId: id, command, exitCode, durationMs });
  }

  exit(id: string): void {
    this.feed(id, { type: 'exit', at: this.now() });
  }

  /** The user is looking at this session now. */
  seen(id: string): void {
    if (!this.entries.has(id)) return;
    this.feed(id, { type: 'seen', at: this.now() });
  }

  /** The session was closed: forget it entirely. */
  forget(id: string): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    if (entry.timer !== null) this.clearTimer(entry.timer);
    this.entries.delete(id);
    if (this.views[id]) {
      const { [id]: _removed, ...rest } = this.views;
      this.views = rest;
      this.deps.onViews(this.views);
    }
  }

  /**
   * Settings changed (agent names, thresholds, on/off): start every session's machine afresh from
   * its current foreground process. Never announces anything (no transition is real here).
   */
  reconfigure(): void {
    for (const entry of this.entries.values()) {
      if (entry.timer !== null) this.clearTimer(entry.timer);
      entry.timer = null;
      entry.machine = initialAgentSession(this.now());
      entry.foreground = null;
    }
    if (Object.keys(this.views).length > 0) {
      this.views = {};
      this.deps.onViews(this.views);
    }
    if (!this.deps.settings().enabled) return;
    for (const entry of this.entries.values())
      if (entry.lastInfo) this.applyForeground(entry, entry.lastInfo);
  }

  dispose(): void {
    for (const entry of this.entries.values())
      if (entry.timer !== null) this.clearTimer(entry.timer);
    this.entries.clear();
  }
}
