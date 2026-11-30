import { describe, expect, it } from 'vitest';
import type { AgentViews } from '@shared/ipc/services/agents';
import type { SessionInfo } from '@shared/protocol/messages';
import {
  AgentService,
  type AgentNotice,
  type AgentSettings,
} from '../../../src/main/services/agents/agentService';
import {
  agentProcessStateFromPs,
  foregroundGroupFromPs,
} from '../../../src/main/services/agents/processes';
import {
  NotificationCenter,
  type NotificationContent,
} from '../../../src/main/services/notifications/notificationCenter';

/** Manual clock + one-shot timers. */
class Clock {
  now = 1_000_000;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  set = (fn: () => void, ms: number): number => {
    const id = this.next++;
    this.timers.push({ at: this.now + ms, fn, id });
    return id;
  };
  clear = (handle: unknown): void => {
    this.timers = this.timers.filter((timer) => timer.id !== handle);
  };
  advance(ms: number): void {
    const end = this.now + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const due = this.timers[0];
      if (!due || due.at > end) break;
      this.timers.shift();
      this.now = due.at;
      due.fn();
    }
    this.now = end;
  }
  get pending(): number {
    return this.timers.length;
  }
}

const settings: AgentSettings = {
  enabled: true,
  agentNames: ['claude', 'codex'],
  waitingAfterMs: 3000,
  commandMinMs: 10_000,
};

function info(id: string, foreground: string | null): SessionInfo {
  return {
    id,
    pid: 100,
    file: '/bin/zsh',
    cols: 80,
    rows: 24,
    cwd: '/tmp',
    foreground,
    title: '',
    status: 'running',
    exitCode: null,
    exitSignal: null,
    lastCommandExit: null,
    restored: false,
    createdAt: 0,
  };
}

function setup(
  options: {
    watched?: string | null;
    groups?: string[];
    process?: 'running' | 'stopped' | 'gone' | null;
  } = {},
) {
  const clock = new Clock();
  const notices: AgentNotice[] = [];
  const views: AgentViews[] = [];
  let current: AgentSettings = settings;
  const service = new AgentService({
    settings: () => current,
    now: () => clock.now,
    setTimer: clock.set,
    clearTimer: clock.clear,
    foregroundGroupNames: () => Promise.resolve(options.groups ?? []),
    ...(options.process !== undefined
      ? { agentProcessState: () => Promise.resolve(options.process ?? null) }
      : {}),
    onViews: (next) => views.push(next),
    onNotice: (notice) => notices.push(notice),
    isWatched: (id) => id === (options.watched ?? null),
  });
  return {
    clock,
    notices,
    views,
    service,
    configure: (next: Partial<AgentSettings>) => {
      current = { ...current, ...next };
    },
  };
}

/** Sustained output for `ms` (activity once per second, as the daemon throttles it). */
function work(t: ReturnType<typeof setup>, id: string, ms: number): void {
  for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
    t.service.activity(id);
    t.clock.advance(1000);
  }
}

describe('AgentService', () => {
  it("decides done from the agent's process: fish's D;0 after ^Z is not done", async () => {
    for (const [process, expected] of [
      ['stopped', 'idle'],
      ['running', 'idle'],
      ['gone', 'done'],
    ] as const) {
      const t = setup({ process });
      t.service.info({ ...info('s1', 'claude'), file: '/opt/homebrew/bin/fish' });
      t.service.signal('s1', { kind: 'command-executed' });
      t.clock.advance(5000);
      t.service.info({ ...info('s1', 'fish'), file: '/opt/homebrew/bin/fish' });
      t.service.signal('s1', { kind: 'command-finished', exitCode: 0 });
      await Promise.resolve();
      await Promise.resolve();
      t.clock.advance(10_000);
      expect(t.service.currentViews().s1?.state ?? 'none', process).toBe(expected);
    }
  });

  it('drives working → waiting with one-shot timers and notifies once', () => {
    const t = setup();
    t.service.info(info('s1', 'claude.exe'));
    expect(t.service.currentViews().s1?.state).toBe('idle');
    t.clock.advance(4000);
    work(t, 's1', 3000);
    expect(t.service.currentViews().s1?.state).toBe('working');
    expect(t.notices).toEqual([]);
    t.clock.advance(5000);
    expect(t.service.currentViews().s1).toMatchObject({ state: 'waiting', reason: 'quiet' });
    expect(t.service.waitingCount()).toBe(1);
    expect(t.notices).toHaveLength(1);
    expect(t.notices[0]).toMatchObject({ kind: 'agent-waiting', sessionId: 's1' });
    // Nothing time-dependent is left: no timers while at rest.
    expect(t.clock.pending).toBe(0);
    t.clock.advance(60_000);
    expect(t.notices).toHaveLength(1);
  });

  it('treats a missing foreground (process just exited) as unknown, without throwing', () => {
    const t = setup();
    t.service.info(info('s1', 'codex'));
    // The daemon sends no foreground at all for an exited process.
    const exited = { ...info('s1', null), foreground: undefined } as unknown as SessionInfo;
    expect(() => {
      t.service.info(exited);
    }).not.toThrow();
    t.clock.advance(10_000);
    expect(t.service.currentViews().s1?.state).toBe('idle');
  });

  it('does not notify for the session the user is watching', () => {
    const t = setup({ watched: 's1' });
    t.service.info(info('s1', 'codex'));
    t.service.bell('s1');
    expect(t.service.currentViews().s1?.state).toBe('waiting');
    expect(t.notices).toEqual([]);
  });

  it('announces an exited agent and clears it once seen', () => {
    const t = setup();
    t.service.info(info('s1', 'codex'));
    t.service.info(info('s1', 'zsh'));
    t.clock.advance(2000);
    expect(t.service.currentViews().s1?.state).toBe('done');
    expect(t.notices.map((n) => n.kind)).toEqual(['agent-done']);
    t.service.seen('s1');
    expect(t.service.currentViews().s1).toBeUndefined();
  });

  it('recognises agents launched through an interpreter (node … codex)', async () => {
    const t = setup({ groups: ['node', '/usr/local/lib/node_modules/@openai/codex/bin/codex'] });
    t.service.info(info('s1', 'node'));
    expect(t.service.currentViews().s1).toBeUndefined();
    await Promise.resolve();
    await Promise.resolve();
    expect(t.service.currentViews().s1).toMatchObject({ agent: 'codex', state: 'idle' });
  });

  it('announces long commands from shell marks, not short ones or agents', () => {
    const t = setup();
    t.service.signal('s1', { kind: 'command-executed' });
    t.service.info(info('s1', 'make'));
    t.clock.advance(12_000);
    t.service.signal('s1', { kind: 'command-finished', exitCode: 2 });
    expect(t.notices).toEqual([
      {
        kind: 'command-finished',
        sessionId: 's1',
        command: 'make',
        exitCode: 2,
        durationMs: 12_000,
      },
    ]);
    t.service.signal('s1', { kind: 'command-executed' });
    t.clock.advance(2000);
    t.service.signal('s1', { kind: 'command-finished', exitCode: 0 });
    expect(t.notices).toHaveLength(1);
  });

  it('follows status-protocol reports and forgets closed sessions', () => {
    const t = setup();
    t.service.signal('s1', { kind: 'status', state: 'working', app: 'claude-code' });
    t.clock.advance(500);
    expect(t.service.currentViews().s1).toMatchObject({
      agent: 'claude',
      state: 'working',
      protocol: true,
    });
    t.service.signal('s1', {
      kind: 'status',
      state: 'blocked',
      reason: 'question',
      message: 'Which?',
    });
    t.clock.advance(500);
    expect(t.service.currentViews().s1).toMatchObject({
      state: 'waiting',
      reason: 'question',
      message: 'Which?',
    });
    t.service.forget('s1');
    expect(t.service.currentViews()).toEqual({});
    expect(t.clock.pending).toBe(0);
  });

  it('reconfigures without announcing anything and can be switched off', () => {
    const t = setup();
    t.service.info(info('s1', 'aider'));
    expect(t.service.currentViews().s1).toBeUndefined();
    t.configure({ agentNames: ['aider'] });
    t.service.reconfigure();
    expect(t.service.currentViews().s1?.agent).toBe('aider');
    t.configure({ enabled: false });
    t.service.reconfigure();
    expect(t.service.currentViews()).toEqual({});
    t.service.bell('s1');
    expect(t.service.currentViews()).toEqual({});
    expect(t.notices).toEqual([]);
  });
});

describe('NotificationCenter', () => {
  function center(enabled = true) {
    const shown: NotificationContent[] = [];
    const clicks: (string | null)[] = [];
    const timers: (() => void)[] = [];
    let click: (() => void) | null = null;
    const notifications = new NotificationCenter({
      backend: {
        show: (content, onClick) => {
          shown.push(content);
          click = onClick;
        },
      },
      enabled: () => enabled,
      sound: () => false,
      summary: (count) => ({ title: `${count} need you`, body: 'first' }),
      onClick: (id) => clicks.push(id),
      setTimer: (fn) => timers.push(fn),
    });
    return {
      notifications,
      shown,
      clicks,
      flush: () => timers.splice(0).forEach((fn) => fn()),
      click: () => click?.(),
    };
  }

  it('coalesces notifications posted together into one summary; click reveals the first', () => {
    const c = center();
    c.notifications.post({ sessionId: 'a', title: 'A', body: 'a' });
    c.notifications.post({ sessionId: 'b', title: 'B', body: 'b' });
    c.notifications.post({ sessionId: 'a', title: 'A2', body: 'a2' });
    c.flush();
    expect(c.shown).toEqual([{ title: '2 need you', body: 'first', silent: true }]);
    c.click();
    expect(c.clicks).toEqual(['a']);
  });

  it('shows a single notification as is, and nothing when disabled', () => {
    const c = center();
    c.notifications.post({ sessionId: 'a', title: 'A', subtitle: 'ws', body: 'a' });
    c.flush();
    expect(c.shown).toEqual([{ title: 'A', subtitle: 'ws', body: 'a', silent: true }]);
    const off = center(false);
    off.notifications.post({ sessionId: 'a', title: 'A', body: 'a' });
    off.flush();
    expect(off.shown).toEqual([]);
  });
});

describe('agent process lookup', () => {
  it('finds the agent below the shell: stopped, running or gone', () => {
    const ps = (stat: string): string =>
      [
        '  100     1 Ss   -fish',
        `  200   100 ${stat} /Users/me/.local/bin/claude`,
        '  300   200 S    /usr/bin/git',
        '  400     1 S    /usr/local/bin/claude',
      ].join('\n');
    expect(agentProcessStateFromPs(ps('T'), 100, ['claude'])).toBe('stopped');
    expect(agentProcessStateFromPs(ps('S+'), 100, ['Claude'])).toBe('running');
    expect(agentProcessStateFromPs(ps('Z'), 100, ['claude'])).toBe('gone');
    // Another terminal's claude (pid 400) is not this shell's.
    expect(agentProcessStateFromPs(ps('T'), 100, ['codex'])).toBe('gone');
    expect(
      agentProcessStateFromPs(ps('T').split('\n').slice(0, 1).join('\n'), 100, ['claude']),
    ).toBe('gone');
  });
});

describe('foreground group lookup', () => {
  it('finds the commands of the terminal foreground group, leader first', () => {
    const ps = [
      '  100   100   300 -zsh',
      '  300   300   300 node',
      '  301   300   300 /opt/lib/codex/bin/codex',
      '  400   400   400 /Applications/Other.app/x',
      '  999   999    -1 launchd',
    ].join('\n');
    expect(foregroundGroupFromPs(ps, 100)).toEqual(['node', '/opt/lib/codex/bin/codex']);
    expect(foregroundGroupFromPs(ps, 999)).toEqual([]);
    expect(foregroundGroupFromPs(ps, 12345)).toEqual([]);
  });

  it('recognises an interpreter running an agent script when no child process exists yet', () => {
    // Real codex 0.155.1 at its update prompt: the foreground group is only `node …/bin/codex`.
    const ps = [
      '  100   100   300 -zsh',
      '  300   300   300 node /Users/x/.local/bin/codex --flag',
    ].join('\n');
    expect(foregroundGroupFromPs(ps, 100)).toEqual(['node', '/Users/x/.local/bin/codex']);
    const plain = ['  100   100   300 -zsh', '  300   300   300 node'].join('\n');
    expect(foregroundGroupFromPs(plain, 100)).toEqual(['node']);
  });
});
