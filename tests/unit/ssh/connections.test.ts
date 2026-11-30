import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionStatus } from '@shared/ssh/connection';
import { SshConnections } from '../../../src/main/services/ssh/connections';
import type { SshRunner } from '../../../src/main/services/ssh/process';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

/** A fake ssh: the master is "up" while `master` is true; -f -N attempts follow `nextAttempt`. */
class FakeSsh {
  master = false;
  nextAttempt: { ok: boolean; stderr: string } = { ok: true, stderr: '' };
  /** When set, the next `-O check` takes its answer now but delivers it only after this. */
  holdNextCheck: Promise<void> | null = null;
  readonly calls: string[][] = [];
  run: SshRunner = (argv) => {
    this.calls.push([...argv]);
    const result = (code: number, stderr = ''): ReturnType<SshRunner> =>
      Promise.resolve({
        exitCode: code,
        signal: null,
        stdout: new Uint8Array(),
        stderr: encode(stderr),
      });
    if (argv[0] === '-O' && argv[1] === 'check' && this.holdNextCheck) {
      const hold = this.holdNextCheck;
      this.holdNextCheck = null;
      const answer = this.master
        ? result(0, 'Master running (pid=1)')
        : result(255, 'Control socket connect: No such file');
      return hold.then(() => answer);
    }
    if (argv[0] === '-O' && argv[1] === 'check')
      return this.master
        ? result(0, 'Master running (pid=1)')
        : result(255, 'Control socket connect: No such file');
    if (argv[0] === '-O' && argv[1] === 'exit') {
      this.master = false;
      return result(0, 'Exit request sent.');
    }
    if (argv[0] === '-f') {
      if (this.nextAttempt.ok) this.master = true;
      return result(this.nextAttempt.ok ? 0 : 255, this.nextAttempt.stderr);
    }
    return result(0);
  };
}

let dir: string;
let ssh: FakeSsh;
let states: ConnectionStatus[];
let connections: SshConnections;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'vt-conn-')));
  ssh = new FakeSsh();
  states = [];
  connections = new SshConnections({
    controlDir: dir,
    configFile: null,
    env: () => ({}),
    logger: { info: () => undefined, warn: () => undefined, error: () => undefined },
    onStatus: (status) => states.push(status),
    run: ssh.run,
  });
});

afterEach(() => {
  connections.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const stateNames = (): string[] => states.map((s) => s.state);

describe('SshConnections', () => {
  it('rejects non-canonical or invalid destinations', () => {
    expect(() => connections.status('bad host')).toThrow();
    expect(() => connections.status(' host')).toThrow();
    expect(connections.status('me@host:22').state).toBe('disconnected');
  });

  it('background connect: connecting → connected; check is shared by concurrent callers', async () => {
    expect((await connections.connect('host')).state).toBe('connected');
    expect(stateNames()).toEqual(['connecting', 'connected']);
    const checks = ssh.calls.filter((c) => c[1] === 'check').length;
    await Promise.all([
      connections.check('host'),
      connections.check('host'),
      connections.check('host'),
    ]);
    expect(ssh.calls.filter((c) => c[1] === 'check').length - checks).toBeLessThanOrEqual(2);
  });

  it('a host that needs interaction ends in needs-auth with ssh’s message', async () => {
    ssh.nextAttempt = { ok: false, stderr: 'me@host: Permission denied (publickey,password).\n' };
    expect(await connections.connect('host')).toEqual({
      target: 'host',
      state: 'needs-auth',
      problem: 'auth',
      message: 'me@host: Permission denied (publickey,password).',
    });
  });

  it('unreachable / changed host key stay disconnected with the problem', async () => {
    ssh.nextAttempt = { ok: false, stderr: 'ssh: connect to host h port 22: Connection refused' };
    expect(await connections.connect('h')).toMatchObject({
      state: 'disconnected',
      problem: 'unreachable',
    });
    // A later check without a master keeps the problem visible.
    await connections.check('h');
    expect(connections.status('h')).toMatchObject({
      state: 'disconnected',
      problem: 'unreachable',
    });
  });

  it('terminal sign-in: connecting → needs-auth on output → connected when the master appears', async () => {
    connections.sessionStarted('host', 's1');
    expect(connections.status('host').state).toBe('connecting');
    connections.sessionActivity('s1');
    await expect.poll(() => connections.status('host').state).toBe('needs-auth');
    ssh.master = true;
    await connections.check('host');
    expect(connections.status('host').state).toBe('connected');
    // Output after the master is up is ordinary terminal output.
    connections.sessionActivity('s1');
    expect(connections.status('host').state).toBe('connected');
  });

  it('a failed sign-in (terminal exits, no master) returns to disconnected', async () => {
    connections.sessionStarted('host', 's1');
    connections.sessionExited('s1');
    await expect.poll(() => connections.status('host').state).toBe('disconnected');
  });

  it('master vanishing unexpectedly is "lost"; an explicit disconnect is not', async () => {
    await connections.connect('host');
    ssh.master = false;
    await connections.check('host');
    expect(connections.status('host').state).toBe('lost');
    // Still lost until something reconnects.
    await connections.check('host');
    expect(connections.status('host').state).toBe('lost');
    await connections.connect('host');
    await connections.disconnect('host');
    await connections.check('host');
    expect(connections.status('host').state).toBe('disconnected');
  });

  it('requireMaster refuses helpers without a master and checks when unsure', async () => {
    await expect(connections.requireMaster('host')).rejects.toMatchObject({ code: 'unavailable' });
    ssh.master = true;
    await expect(connections.requireMaster('host')).resolves.toMatchObject({
      target: { host: 'host' },
    });
  });

  it('session exits trigger a debounced recheck of every destination', async () => {
    await connections.connect('a');
    await connections.connect('b');
    ssh.master = false;
    connections.sessionExited('unknown-session');
    await expect
      .poll(() => [connections.status('a').state, connections.status('b').state])
      .toEqual(['lost', 'lost']);
  });

  it('forget drops a destination', async () => {
    await connections.connect('host');
    await connections.disconnect('host');
    connections.forget('host');
    expect(connections.statuses()).toEqual([]);
  });

  it('a check that probed before a disconnect never turns it into "lost"', async () => {
    expect((await connections.connect('host')).state).toBe('connected');
    // The probe sees the master up — and answers only after the user disconnected meanwhile.
    let release: () => void = () => undefined;
    ssh.holdNextCheck = new Promise((resolve) => {
      release = resolve;
    });
    const staleCheck = connections.check('host');
    await connections.disconnect('host');
    release();
    await staleCheck;
    await connections.check('host');
    expect(connections.status('host').state).toBe('disconnected');
    expect(stateNames()).not.toContain('lost');
  });
});
