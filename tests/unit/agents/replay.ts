/**
 * Replays recorded or synthetic PTY output through the agent state machine the way vtermd + main
 * feed it: output → throttled `activity` (leading edge, 1 s), OSC sequences → `signal`, BEL →
 * `bell`, with ticks delivered exactly at the machine's deadlines.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  initialAgentSession,
  nextDeadline,
  stepAgent,
  type AgentConfig,
  type AgentEvent,
  type AgentSession,
} from '@shared/agents/machine';
import {
  parseOsc777,
  parseOsc9,
  parseOsc99,
  parseProgramStatus,
  type TerminalSignal,
} from '@shared/agents/signals';
import { parseOsc133 } from '@shared/terminal/osc';

export interface Fixture {
  readonly source: string;
  readonly note: string;
  readonly chunks: readonly { readonly t: number; readonly data: string }[];
}

export function loadFixture(name: string): Fixture {
  return JSON.parse(readFileSync(join(__dirname, 'fixtures', name), 'utf8')) as Fixture;
}

export const config: AgentConfig = { agentNames: ['claude', 'codex'], waitingAfterMs: 5000 };

/** Signals and bells contained in a chunk of terminal output, in order. */
export function scan(text: string): ({ bell: true } | { signal: TerminalSignal })[] {
  const out: ({ bell: true } | { signal: TerminalSignal })[] = [];
  const pattern = /\x1b\](\d+);([^\x07\x1b]*)(?:\x07|\x1b\\)|\x07/g;
  for (const match of text.matchAll(pattern)) {
    if (match[0] === '\x07') {
      out.push({ bell: true });
      continue;
    }
    const code = Number(match[1]);
    const data = match[2] ?? '';
    let signal: TerminalSignal | null = null;
    if (code === 7501) signal = parseProgramStatus(data);
    else if (code === 9) signal = parseOsc9(data);
    else if (code === 777) signal = parseOsc777(data);
    else if (code === 99) signal = parseOsc99(data);
    else if (code === 133) {
      const mark = parseOsc133(data);
      if (mark?.kind === 'command-executed') signal = { kind: 'command-executed' };
      if (mark?.kind === 'command-finished')
        signal = { kind: 'command-finished', exitCode: mark.exitCode };
    }
    if (signal) out.push({ signal });
  }
  return out;
}

export interface Timeline {
  readonly states: {
    readonly at: number;
    readonly state: string;
    readonly reason: string | null;
  }[];
  readonly final: AgentSession;
}

/** Runs events (sorted by time) through the machine, inserting ticks at every deadline. */
export function run(
  events: readonly AgentEvent[],
  until: number,
  start: AgentSession = initialAgentSession(0),
  cfg: AgentConfig = config,
): Timeline {
  const sorted = [...events].sort((a, b) => a.at - b.at);
  let s = start;
  const states: Timeline['states'] = [{ at: s.since, state: s.state, reason: s.reason }];
  const record = (): void => {
    const last = states[states.length - 1];
    if (last?.state !== s.state || last.reason !== s.reason)
      states.push({ at: s.since, state: s.state, reason: s.reason });
  };
  const apply = (event: AgentEvent): void => {
    s = stepAgent(s, event, cfg);
    record();
  };
  const tickUntil = (time: number): void => {
    for (;;) {
      const deadline = nextDeadline(s, cfg);
      if (deadline === null || deadline > time) return;
      apply({ type: 'tick', at: deadline });
    }
  };
  for (const event of sorted) {
    tickUntil(event.at);
    apply(event);
  }
  tickUntil(until);
  return { states, final: s };
}

/** Converts output chunks into machine events like the daemon does (activity throttled 1 s). */
export function outputEvents(chunks: readonly { t: number; text: string }[]): AgentEvent[] {
  const events: AgentEvent[] = [];
  let lastActivity = Number.NEGATIVE_INFINITY;
  for (const chunk of chunks) {
    for (const item of scan(chunk.text)) {
      events.push(
        'bell' in item
          ? { type: 'bell', at: chunk.t }
          : { type: 'signal', signal: item.signal, at: chunk.t },
      );
    }
    if (chunk.t - lastActivity >= 1000) {
      lastActivity = chunk.t;
      events.push({ type: 'output', at: chunk.t });
    }
  }
  return events;
}

export function fixtureEvents(fixture: Fixture, offset = 0): AgentEvent[] {
  return outputEvents(
    fixture.chunks.map((chunk) => ({
      t: chunk.t + offset,
      text: Buffer.from(chunk.data, 'base64').toString('utf8'),
    })),
  );
}

/** Output every `interval` ms in [from, to). */
export function steadyOutput(from: number, to: number, interval = 1000): AgentEvent[] {
  const events: AgentEvent[] = [];
  for (let at = from; at < to; at += interval) events.push({ type: 'output', at });
  return events;
}

export const status = (at: number, data: string): AgentEvent => {
  const signal = parseProgramStatus(data);
  if (!signal) throw new Error(`bad status ${data}`);
  return { type: 'signal', signal, at };
};

export const b64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');
