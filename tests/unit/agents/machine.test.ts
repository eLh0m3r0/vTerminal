import { describe, expect, it } from 'vitest';
import {
  AGENT_TIMING,
  agentView,
  initialAgentSession,
  nextDeadline,
  stepAgent,
  type AgentEvent,
} from '@shared/agents/machine';
import { b64, config, fixtureEvents, loadFixture, run, status, steadyOutput } from './replay';

const fg = (at: number, name: string | null): AgentEvent => ({ type: 'foreground', name, at });
const states = (timeline: ReturnType<typeof run>): string[] =>
  timeline.states.map((s) => (s.reason ? `${s.state}:${s.reason}` : s.state));

describe('agent detection', () => {
  it('a plain shell never becomes an agent session', () => {
    const t = run(
      [fg(0, 'zsh'), ...steadyOutput(100, 10_000), { type: 'bell', at: 11_000 }],
      30_000,
    );
    expect(states(t)).toEqual(['none']);
    expect(agentView(t.final)).toBeNull();
  });

  it('the foreground agent is detected as idle; startup drawing is not work', () => {
    const t = run(
      [fg(0, 'zsh'), fg(1000, 'claude.exe'), ...steadyOutput(1000, 3500, 1000)],
      20_000,
    );
    expect(states(t)).toEqual(['none', 'idle']);
    expect(t.final.agent).toBe('claude');
  });

  it('a failed foreground lookup (null) is unknown, not "agent gone"', () => {
    const t = run([fg(0, 'codex'), fg(5000, null)], 60_000);
    expect(states(t)).toEqual(['none', 'idle']);
  });
});

describe('activity heuristics (no status protocol)', () => {
  it('working → waiting after the quiet threshold, no flicker in between', () => {
    const t = run(
      [fg(0, 'codex'), { type: 'input', at: 9_900 }, ...steadyOutput(10_000, 30_000)],
      60_000,
    );
    // Echo window swallows the first output, the second starts the candidate, the third confirms.
    expect(t.states.map((s) => s.state)).toEqual(['none', 'idle', 'working', 'waiting']);
    const working = t.states[2];
    expect(working?.at).toBe(12_000);
    expect(t.states[3]).toEqual({
      at: 29_000 + config.waitingAfterMs,
      state: 'waiting',
      reason: 'quiet',
    });
  });

  it("the echo of the user's typing is never work", () => {
    const typing: AgentEvent[] = [];
    for (let at = 10_000; at < 20_000; at += 300) {
      typing.push({ type: 'input', at });
      typing.push({ type: 'output', at: at + 5 });
    }
    expect(states(run([fg(0, 'codex'), ...typing], 40_000))).toEqual(['none', 'idle']);
  });

  it('one short burst (a redraw) is not work', () => {
    const t = run(
      [fg(0, 'codex'), { type: 'output', at: 10_000 }, { type: 'output', at: 13_000 }],
      30_000,
    );
    expect(states(t)).toEqual(['none', 'idle']);
  });

  it('bell and notifications mean waiting; a bell right after typing does not', () => {
    expect(states(run([fg(0, 'codex'), { type: 'bell', at: 5000 }], 9000))).toEqual([
      'none',
      'idle',
      'waiting:bell',
    ]);
    expect(
      states(run([fg(0, 'codex'), { type: 'input', at: 4900 }, { type: 'bell', at: 5000 }], 9000)),
    ).toEqual(['none', 'idle']);
    const notified = run(
      [
        fg(0, 'codex'),
        { type: 'signal', signal: { kind: 'notify', title: 'Codex', body: 'Approve?' }, at: 7000 },
      ],
      9000,
    );
    expect(states(notified)).toEqual(['none', 'idle', 'waiting:notification']);
    expect(notified.final.message).toBe('Approve?');
  });

  it('ConEmu progress drives working directly', () => {
    const t = run(
      [
        fg(0, 'gemini'),
        { type: 'signal', signal: { kind: 'progress', state: 'busy' }, at: 4000 },
        { type: 'signal', signal: { kind: 'progress', state: 'clear' }, at: 8000 },
      ],
      30_000,
      initialAgentSession(0),
      { ...config, agentNames: ['gemini'] },
    );
    expect(states(t)).toEqual(['none', 'idle', 'working', 'waiting:quiet']);
    expect(t.states[3]?.at).toBe(8000 + config.waitingAfterMs);
  });
});

describe('done needs proof', () => {
  it('the agent leaving the foreground briefly is not done', () => {
    const t = run([fg(0, 'codex'), fg(5000, 'zsh'), fg(5500, 'codex')], 30_000);
    expect(states(t)).toEqual(['none', 'idle']);
  });

  it('the agent gone from the foreground for a while is done; seeing it clears it', () => {
    const t = run([fg(0, 'codex'), fg(5000, 'zsh')], 30_000);
    expect(states(t)).toEqual(['none', 'idle', 'done']);
    expect(t.states[2]?.at).toBe(5000 + AGENT_TIMING.doneAfterMs);
    const seen = stepAgent(t.final, { type: 'seen', at: 31_000 }, config);
    expect(seen.state).toBe('none');
    expect(agentView(seen)).toBeNull();
  });

  it('the shell reporting the command finished (OSC 133;D) is immediate proof', () => {
    const t = run(
      [
        fg(0, 'codex'),
        { type: 'signal', signal: { kind: 'command-finished', exitCode: 0 }, at: 9000 },
      ],
      9001,
    );
    expect(states(t)).toEqual(['none', 'idle', 'done']);
  });

  it('Ctrl-Z (a stopped job) is not done; fg brings the agent back; a later exit is', () => {
    const finishedWith = (exitCode: number, at: number): AgentEvent => ({
      type: 'signal',
      signal: { kind: 'command-finished', exitCode },
      at,
    });
    for (const stopped of [145, 146, 149, 150]) {
      const t = run(
        [
          fg(0, 'claude'),
          { type: 'input', at: 9_900 },
          ...steadyOutput(10_000, 14_000),
          // ^Z: the shell is back at its prompt, the agent is stopped, not gone.
          finishedWith(stopped, 15_000),
          fg(15_010, 'zsh'),
          // Shell output while the agent is stopped is not the agent working.
          { type: 'input', at: 16_000 },
          ...steadyOutput(20_000, 26_000),
          // fg: the agent is in front again and keeps being tracked.
          fg(40_000, 'claude'),
          { type: 'input', at: 40_100 },
          ...steadyOutput(45_000, 50_000),
          // It really ends this time.
          finishedWith(0, 60_000),
        ],
        61_000,
      );
      expect(states(t), `exit status ${stopped}`).toEqual([
        'none',
        'idle',
        'working',
        'idle',
        'working',
        'waiting:quiet',
        'done',
      ]);
    }
  });

  it("done is decided by the agent's process, not by the shell's report (fish says 0 after ^Z)", () => {
    const finished = (
      at: number,
      process: 'running' | 'stopped' | 'gone' | undefined,
      exitCode = 0,
    ): AgentEvent => ({
      type: 'signal',
      signal: { kind: 'command-finished', exitCode },
      at,
      ...(process ? { process } : {}),
    });
    const base: AgentEvent[] = [fg(0, 'claude'), { type: 'input', at: 9_900 }];
    // Stopped (^Z in fish: D;0) or still running (backgrounded): not done.
    for (const process of ['stopped', 'running'] as const) {
      const t = run([...base, finished(15_000, process), fg(15_010, 'fish')], 60_000);
      expect(states(t), process).toEqual(['none', 'idle']);
      expect(t.final.suspended, process).toBe(true);
    }
    // Gone: done, whatever the status (even one that looks like a stop).
    expect(states(run([...base, finished(15_000, 'gone', 148)], 16_000))).toEqual([
      'none',
      'idle',
      'done',
    ]);
    // Unknown (no lookup): the exit status decides, as before.
    expect(states(run([...base, finished(15_000, undefined, 0)], 16_000))).toEqual([
      'none',
      'idle',
      'done',
    ]);
  });

  it('a stopped agent resumed in the background (bg) is not done when the bg command ends', () => {
    const t = run(
      [
        fg(0, 'claude'),
        { type: 'signal', signal: { kind: 'command-finished', exitCode: 146 }, at: 5000 },
        fg(5010, 'zsh'),
        { type: 'signal', signal: { kind: 'command-executed' }, at: 7000 },
        { type: 'signal', signal: { kind: 'command-finished', exitCode: 0 }, at: 7010 },
      ],
      30_000,
    );
    expect(states(t)).toEqual(['none', 'idle']);
  });

  it('over SSH (in-band only) a stopped agent is not done either', () => {
    const t = run(
      [
        status(1000, 'state=working:app=claude-code'),
        { type: 'signal', signal: { kind: 'command-finished', exitCode: 146 }, at: 9000 },
      ],
      30_000,
    );
    expect(t.final.state).not.toBe('done');
  });

  it('an agent inside tmux (foreground "tmux") is never guessed', () => {
    const t = run([fg(0, 'tmux'), ...steadyOutput(1000, 20_000)], 40_000);
    expect(states(t)).toEqual(['none']);
  });

  it('an agent ended by a signal (^C, kill) is done', () => {
    for (const killed of [130, 137, 143]) {
      const t = run(
        [
          fg(0, 'codex'),
          { type: 'signal', signal: { kind: 'command-finished', exitCode: killed }, at: 9000 },
        ],
        9001,
      );
      expect(states(t)).toEqual(['none', 'idle', 'done']);
    }
  });

  it('a session exit ends the agent; without an agent nothing is claimed', () => {
    expect(states(run([fg(0, 'claude'), { type: 'exit', at: 4000 }], 5000))).toEqual([
      'none',
      'idle',
      'done',
    ]);
    expect(states(run([fg(0, 'zsh'), { type: 'exit', at: 4000 }], 5000))).toEqual(['none']);
  });
});

describe('status protocol (OSC 7501)', () => {
  const working = (at: number): AgentEvent => status(at, 'state=working:app=claude-code');

  it('protocol states win over heuristics and are shown after settling', () => {
    const t = run(
      [
        fg(0, 'claude.exe'),
        status(500, 'state=idle:app=claude-code'),
        working(10_000),
        ...steadyOutput(10_000, 40_000),
        status(40_000, `state=blocked:app=claude-code:kind=permission:msg=${b64('Allow Bash?')}`),
        working(60_000),
        status(90_000, 'state=done:app=claude-code'),
        // Output while done (e.g. the agent redrawing) must not flip it back to working.
        ...steadyOutput(95_000, 99_000),
      ],
      120_000,
    );
    expect(states(t)).toEqual([
      'none',
      'idle',
      'working',
      'waiting:permission',
      'working',
      'waiting:turn-complete',
    ]);
    expect(t.states[2]?.at).toBe(10_000);
    expect(t.final.protocol).toBe(true);
  });

  it('a state that reverts within the settle time never shows (no flicker)', () => {
    const t = run(
      [
        fg(0, 'claude.exe'),
        working(1000),
        status(5000, 'state=blocked:app=claude-code:kind=question'),
        working(5000 + AGENT_TIMING.protocolSettleMs - 100),
      ],
      20_000,
    );
    expect(states(t)).toEqual(['none', 'idle', 'working']);
  });

  it('a status report alone identifies the agent; sub-task reports are ignored', () => {
    const t = run([status(1000, 'state=working:app=claude-code')], 3000);
    expect(states(t)).toEqual(['none', 'idle', 'working']);
    expect(t.final.agent).toBe('claude');
    const sub = run([fg(0, 'claude'), status(1000, 'state=blocked:app=claude-code:id=t1')], 3000);
    expect(states(sub)).toEqual(['none', 'idle']);
  });

  it('bells and notifications do not override the protocol; clear hands back to heuristics', () => {
    const t = run(
      [
        fg(0, 'claude'),
        working(1000),
        { type: 'bell', at: 5000 },
        status(8000, 'state=clear'),
        ...steadyOutput(8000, 8001),
      ],
      30_000,
    );
    expect(states(t)).toEqual(['none', 'idle', 'working', 'waiting:quiet']);
    expect(t.final.protocol).toBe(false);
  });

  it('a protocol-speaking agent briefly out of the foreground is not done', () => {
    const t = run([fg(0, 'claude'), working(1000), fg(3000, 'vim'), fg(6000, 'claude')], 30_000);
    expect(states(t)).toEqual(['none', 'idle', 'working']);
  });
});

describe('real captures', () => {
  it('claude idle at its trust prompt: idle, then done when it exits (state=clear, then gone)', () => {
    const events = [
      fg(0, 'claude.exe'),
      ...fixtureEvents(loadFixture('claude-2.1.321-trust-prompt.json')),
      fg(8600, 'zsh'),
    ];
    const t = run(events, 20_000);
    expect(states(t)).toEqual(['none', 'idle', 'done']);
  });

  it('codex at its update prompt stays idle (startup output is not work)', () => {
    const events = [
      fg(0, 'codex'),
      ...fixtureEvents(loadFixture('codex-0.155.1-update-prompt.json')),
    ];
    expect(states(run(events, 60_000))).toEqual(['none', 'idle']);
  });

  it('claude without the protocol: idle startup, then heuristics drive working → waiting', () => {
    const events = [
      fg(0, 'claude.exe'),
      ...fixtureEvents(loadFixture('claude-2.1.321-no-status-protocol.json')),
      { type: 'input', at: 20_000 } as const,
      ...steadyOutput(20_050, 32_000),
    ];
    expect(states(run(events, 60_000))).toEqual(['none', 'idle', 'working', 'waiting:quiet']);
  });
});

describe('deadlines', () => {
  it('nothing is scheduled while idle (no timers at rest)', () => {
    const s = stepAgent(initialAgentSession(0), fg(0, 'codex'), config);
    expect(nextDeadline(s, config)).toBeNull();
  });
});

describe('terminals without a known foreground (SSH)', () => {
  it('an agent is recognised from the status protocol alone and ends with its "clear"', () => {
    const t = run(
      [
        // No foreground events at all: the local process is ssh, its foreground unknown.
        status(500, 'state=idle:app=claude-code'),
        status(1000, 'state=working:app=claude-code'),
        status(5000, `state=blocked:app=claude-code:kind=permission:msg=${b64('Allow?')}`),
        status(9000, 'state=clear'),
      ],
      20_000,
    );
    expect(states(t)).toEqual(['none', 'idle', 'working', 'waiting:permission', 'done']);
  });

  it('notifications without a recognised agent claim nothing (no false agent, no false done)', () => {
    const t = run(
      [
        { type: 'signal', signal: { kind: 'notify', title: 'hi' }, at: 1000 },
        { type: 'bell', at: 2000 },
      ],
      10_000,
    );
    expect(states(t)).toEqual(['none']);
  });

  it('on a local terminal, "clear" alone is not proof: the agent must leave the foreground', () => {
    const t = run(
      [
        fg(0, 'zsh'),
        fg(100, 'claude'),
        status(500, 'state=working:app=claude-code'),
        status(4000, 'state=clear'),
      ],
      20_000,
    );
    expect(states(t)).not.toContain('done');
  });
});
