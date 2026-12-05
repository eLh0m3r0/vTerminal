/**
 * The main-process session service against a real daemon: what "restored" means, that sessions
 * no layout shows are reported and never ended, and that ending sessions never starts a daemon
 * just to shut it down. Also the launcher's behaviour while a daemon is shutting down.
 */
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Socket } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it } from 'vitest';
import type { Host, TerminalRequest } from '@shared/host/types';
import type { ServiceProblem } from '@shared/ipc/services/sessions';
import { homeLayout } from '@shared/protocol/paths';
import { DaemonClient } from '../../src/daemon/client';
import { connectDaemon, ensureDaemon, type EnsureDaemonOptions } from '../../src/daemon/launch';
import type { Logger } from '../../src/main/log';
import { SessionService } from '../../src/main/services/sessions/sessionService';
import {
  DAEMON_SCRIPT,
  NATIVE_PATH,
  baseEnv,
  isAlive,
  tempHome,
  waitFor,
  waitForExit,
} from './helpers/daemon';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const silent: Logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const contents = { isDestroyed: () => false } as unknown as WebContents;
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const readText = (path: string): string | null => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
};

function launchOptions(home: string, requestTimeoutMs?: number): EnsureDaemonOptions {
  return {
    execPath: process.execPath,
    runAsNode: false,
    script: DAEMON_SCRIPT,
    home,
    nativePath: NATIVE_PATH,
    idleMs: 60_000,
    connect: {
      clientName: 'integration-test',
      ...(requestTimeoutMs === undefined ? {} : { requestTimeoutMs }),
    },
  };
}

/** Ends whatever daemon runs in `home` (and its sessions), then removes the home. */
async function endDaemonIn(home: string): Promise<void> {
  const client = await connectDaemon(homeLayout(home).socket).catch(() => null);
  if (client) {
    const pid = client.daemonPid;
    const pids = (await client.request('list', {})).flatMap((s) => (s.pid ? [s.pid] : []));
    await client.request('shutdown', { endSessions: true });
    client.close();
    await waitForExit(pid);
    for (const p of pids) await waitForExit(p);
  }
  rmSync(home, { recursive: true, force: true });
}

/** Notice keys raised by the services of the current test. */
const noticesSeen: string[] = [];

/** Sessions the service must refuse to start (as main does for recovered SSH sessions). */
const unstartable = new Set<string>();

function service(
  home: string,
  {
    nativePath,
    problems,
    requestTimeoutMs,
    build,
    restartAnswers,
    foreignStopWaitMs,
    requests,
  }: {
    nativePath?: string;
    problems?: ServiceProblem[];
    requestTimeoutMs?: number;
    /** The daemon build this app starts and expects (unset: not checked). */
    build?: { id: string; script?: string };
    /** Answers to "restart the session service?", recording the reasons asked with. */
    restartAnswers?: { answer: boolean; asked: string[] };
    foreignStopWaitMs?: number;
    /** Records what the host was asked to start. */
    requests?: TerminalRequest[];
  } = {},
): { service: SessionService; starts: () => number } {
  let starts = 0;
  const layout = homeLayout(home);
  const sessions: SessionService = new SessionService({
    ensureDaemon: () => {
      starts += 1;
      return ensureDaemon({
        ...launchOptions(home, requestTimeoutMs),
        ...(nativePath ? { nativePath } : {}),
        ...(build ? { build: build.id, script: build.script ?? DAEMON_SCRIPT } : {}),
      });
    },
    connectDaemon: () => connectDaemon(layout.socket),
    socketPath: layout.socket,
    sessionsDir: layout.sessionsDir,
    logger: silent,
    events: {
      data: () => undefined,
      info: () => undefined,
      exit: () => undefined,
      activity: () => undefined,
      bell: () => undefined,
      problem: (problem) => {
        problems?.push(problem);
      },
    },
    hostFor: () =>
      ({
        spawnTerminal: async (request: TerminalRequest) => {
          requests?.push(request);
          const info = await sessions.create({
            id: request.sessionId,
            spec: {
              file: '/bin/sh',
              args: [],
              cwd: request.cwd,
              env: baseEnv(),
              cols: request.cols,
              rows: request.rows,
            },
            scrollback: request.scrollback,
            ...(request.restoreBanner !== undefined
              ? { restore: { banner: request.restoreBanner } }
              : {}),
          });
          return { sessionId: info.id, pid: info.pid, file: info.file, cwd: info.cwd };
        },
      }) as unknown as Host,
    scrollback: () => 1000,
    restoreBanner: () => '-- restored --',
    confirmServiceRestart: (reason) => {
      restartAnswers?.asked.push(reason);
      return Promise.resolve(restartAnswers?.answer ?? false);
    },
    ...(build ? { expectedBuild: () => build.id } : {}),
    ...(foreignStopWaitMs !== undefined ? { foreignStopWaitMs } : {}),
    notify: (notice) => {
      noticesSeen.push(notice.key);
    },
    assertStartable: (args) => {
      if (unstartable.has(args.id)) throw new Error(`${args.id} must not be started`);
    },
  });
  cleanups.push(() => {
    sessions.disconnect();
  });
  return { service: sessions, starts: () => starts };
}

const open = (sessions: SessionService, id: string) =>
  sessions.open({ id, workspaceId: 'w1', cwd: '/tmp', cols: 80, rows: 24 }, contents);

describe('session service', () => {
  it('reports "restored" only when the daemon actually loaded a snapshot', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { sessionsDir } = homeLayout(home);
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    writeFileSync(`${sessionsDir}/corrupt1.json`, '{ not a snapshot');
    const { service: sessions } = service(home);

    const fresh = await open(sessions, 'corrupt1');
    expect(fresh.origin).toBe('created');
    expect(fresh.attach.info.restored).toBe(false);
    expect(fresh.attach.snapshot).not.toContain('-- restored --');
    // The user is told, and the bad file is kept aside instead of being tried at every start.
    expect(noticesSeen).toEqual(['notices.restoreFailed']);
    expect(readdirSync(sessionsDir)).toContain('corrupt1.json.bad');
    noticesSeen.length = 0;

    // A real snapshot (written on SIGTERM, as at a reboot) does restore.
    const client = await sessions.connection();
    const pid = client.daemonPid;
    process.kill(pid, 'SIGTERM');
    await waitForExit(pid);
    await waitFor(() => readdirSync(sessionsDir).includes('corrupt1.json'));
    const again = await open(sessions, 'corrupt1');
    expect(again.origin).toBe('restored');
    expect(again.attach.snapshot).toContain('-- restored --');
    expect((await open(sessions, 'corrupt1')).origin).toBe('existing');
  });

  it('a saved command runs only in a session started afresh, never on a restore (SPEC §4.2)', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { sessionsDir } = homeLayout(home);
    const requests: TerminalRequest[] = [];
    const { service: sessions } = service(home, { requests });
    const run = { command: 'echo hi' };
    const args = { id: 'run1', workspaceId: 'w1', cwd: '/tmp', cols: 80, rows: 24, run };
    expect((await sessions.open(args, contents)).origin).toBe('created');
    expect(requests.map((request) => request.run)).toEqual([run]);
    // Re-attaching to the running session starts nothing.
    expect((await sessions.open(args, contents)).origin).toBe('existing');
    expect(requests).toHaveLength(1);
    // Restart (the user's action) runs it again.
    await sessions.restart(args, contents);
    expect(requests[1]?.run).toEqual(run);
    // After a "reboot" the session comes back from its snapshot as a plain shell.
    const client = await sessions.connection();
    const pid = client.daemonPid;
    process.kill(pid, 'SIGTERM');
    await waitForExit(pid);
    await waitFor(() => readdirSync(sessionsDir).includes('run1.json'));
    expect((await sessions.open(args, contents)).origin).toBe('restored');
    expect(requests[2]?.restoreBanner).toBeDefined();
    expect(requests[2]?.run).toBeUndefined();
  });

  it('input typed while the session service was lost never reaches the shell that replaces it', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const problems: ServiceProblem[] = [];
    const { service: sessions } = service(home, { problems });
    await open(sessions, 'lost1');
    const pid = (await sessions.connection()).daemonPid;
    process.kill(pid, 'SIGKILL');
    await waitForExit(pid);
    await waitFor(() => problems.some((problem) => problem.kind === 'lost'));
    // Typed for the old shell (say, a password at its `sudo`): the session comes back as a new
    // shell, which must not run it. The window is told how much was not sent.
    const file = join(home, 'held.txt');
    for (const part of ['echo held-$((40', '+2)) ', `>> ${file}\n`]) {
      sessions.write('lost1', part, 'utf8');
    }
    const again = await open(sessions, 'lost1');
    expect(again.origin).not.toBe('existing');
    expect(again.droppedInput).toBe(`echo held-$((40+2)) >> ${file}\n`.length);
    await sleep(500);
    expect(readText(file)).toBeNull();
  });

  it('input sent while only the connection was lost reaches the same process, in order', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const problems: ServiceProblem[] = [];
    const { service: sessions } = service(home, { problems });
    const first = await open(sessions, 'conn1');
    // The connection breaks; the session service and the shell live on.
    const client = await sessions.connection();
    (client as unknown as { socket: { destroy(error: Error): void } }).socket.destroy(
      new Error('connection reset'),
    );
    await waitFor(() => problems.some((problem) => problem.kind === 'lost'));
    const file = join(home, 'held.txt');
    for (const part of ['echo held-$((40', '+2)) ', `>> ${file}\n`]) {
      sessions.write('conn1', part, 'utf8');
    }
    sessions.write('other1', `echo wrong >> ${file}\n`, 'utf8');
    const again = await open(sessions, 'conn1');
    expect(again.origin).toBe('existing');
    expect(again.attach.info.pid).toBe(first.attach.info.pid);
    expect(again.droppedInput).toBeUndefined();
    await waitFor(() => readText(file) === 'held-42\n');
    await sleep(300);
    expect(readText(file)).toBe('held-42\n');
  });

  describe('a session service of another build (an app update) or a moved app', () => {
    /** Starts the daemon of an "older app" (build `old`) running session `s1`. */
    async function oldDaemon(home: string, script = DAEMON_SCRIPT): Promise<number> {
      const { client } = await ensureDaemon({ ...launchOptions(home), build: 'old', script });
      await client.request('create', {
        id: 's1',
        spec: { file: '/bin/sh', args: [], cwd: '/tmp', env: baseEnv(), cols: 80, rows: 24 },
        scrollback: 1000,
      });
      const pid = client.daemonPid;
      client.close();
      return pid;
    }

    it('is offered for a restart; Not Now keeps it for this launch and is not asked again', async () => {
      const home = tempHome();
      cleanups.push(() => endDaemonIn(home));
      const oldPid = await oldDaemon(home);
      const restartAnswers = { answer: false, asked: [] as string[] };
      const { service: sessions } = service(home, { build: { id: 'new' }, restartAnswers });
      const kept = await open(sessions, 's1');
      expect(restartAnswers.asked).toEqual(['build']);
      expect(kept.origin).toBe('existing');
      expect((await sessions.connection()).daemonPid).toBe(oldPid);
      sessions.disconnect();
      await open(sessions, 's2');
      expect(restartAnswers.asked).toEqual(['build']);
    });

    it('Restart replaces it with this build; the sessions come back from their snapshots', async () => {
      const home = tempHome();
      cleanups.push(() => endDaemonIn(home));
      const oldPid = await oldDaemon(home);
      const restartAnswers = { answer: true, asked: [] as string[] };
      const { service: sessions } = service(home, { build: { id: 'new' }, restartAnswers });
      const back = await open(sessions, 's1');
      expect(restartAnswers.asked).toEqual(['build']);
      expect(isAlive(oldPid)).toBe(false);
      const client = await sessions.connection();
      expect(client.daemonPid).not.toBe(oldPid);
      expect(client.daemonBuild?.id).toBe('new');
      expect(back.origin).toBe('restored');
    });

    it('a service whose files are gone is offered for a restart, even of the same build', async () => {
      const home = tempHome();
      cleanups.push(() => endDaemonIn(home));
      // The "installed app" the service runs from is moved away after it started.
      // (Next to the real bundle: it loads its modules relative to itself.)
      const copy = join(dirname(DAEMON_SCRIPT), `moved-${process.pid}-${Date.now()}.cjs`);
      cleanups.push(() => {
        rmSync(copy, { force: true });
      });
      copyFileSync(DAEMON_SCRIPT, copy);
      const { client } = await ensureDaemon({ ...launchOptions(home), build: 'new', script: copy });
      client.close();
      rmSync(copy);
      const restartAnswers = { answer: true, asked: [] as string[] };
      const { service: sessions } = service(home, { build: { id: 'new' }, restartAnswers });
      await open(sessions, 'fresh1');
      expect(restartAnswers.asked).toEqual(['moved']);
      expect((await sessions.connection()).daemonBuild?.script).toBe(DAEMON_SCRIPT);
    });

    it('the service of this very build is adopted without asking', async () => {
      const home = tempHome();
      cleanups.push(() => endDaemonIn(home));
      const { client } = await ensureDaemon({ ...launchOptions(home), build: 'same' });
      const pid = client.daemonPid;
      client.close();
      const restartAnswers = { answer: true, asked: [] as string[] };
      const { service: sessions } = service(home, { build: { id: 'same' }, restartAnswers });
      await open(sessions, 'x1');
      expect(restartAnswers.asked).toEqual([]);
      expect((await sessions.connection()).daemonPid).toBe(pid);
    });
  });

  it('lists sessions that no layout shows and never ends them', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { service: sessions } = service(home);
    await open(sessions, 'shown1');
    await open(sessions, 'orphan1');
    const orphans = await sessions.orphans(['shown1']);
    expect(orphans.map((o) => o.id)).toEqual(['orphan1']);
    // Asking again (as every app start does) still finds it running.
    const client = await sessions.connection();
    expect((await client.request('info', { id: 'orphan1' })).status).toBe('running');
    expect((await sessions.orphans([])).map((o) => o.id).sort()).toEqual(['orphan1', 'shown1']);
  });

  it('a session that must not be started again (recovered SSH) is neither started nor restarted', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    cleanups.push(() => {
      unstartable.clear();
    });
    const { service: sessions } = service(home);
    const live = await open(sessions, 'remote1');
    unstartable.add('remote1');
    unstartable.add('gone1');
    // Attaching to the running session is fine; replacing its process or creating one is not.
    expect((await open(sessions, 'remote1')).origin).toBe('existing');
    await expect(
      sessions.restart(
        { id: 'remote1', workspaceId: 'w1', cwd: '/tmp', cols: 80, rows: 24 },
        contents,
      ),
    ).rejects.toThrow('must not be started');
    const client = await sessions.connection();
    const info = await client.request('info', { id: 'remote1' });
    expect([info.status, info.pid]).toEqual(['running', live.attach.info.pid]);
    await expect(open(sessions, 'gone1')).rejects.toThrow('must not be started');
    expect((await client.request('list', {})).map((s) => s.id)).toEqual(['remote1']);
  });

  it('ending all sessions or one session starts no daemon when none runs', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { sessionsDir, socket } = homeLayout(home);
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    writeFileSync(`${sessionsDir}/left1.json`, '{}');
    writeFileSync(`${sessionsDir}/left2.json`, '{}');
    writeFileSync(`${sessionsDir}/notes.txt`, 'not ours');
    const { service: sessions, starts } = service(home);

    await sessions.kill('left1');
    expect(readdirSync(sessionsDir).sort()).toEqual(['left2.json', 'notes.txt']);
    expect(await sessions.orphans([])).toEqual([]);
    await sessions.endAll();
    expect(starts()).toBe(0);
    expect(existsSync(socket)).toBe(false);
    // Leftover snapshots would otherwise bring terminals back as "restored".
    expect(readdirSync(sessionsDir)).toEqual(['notes.txt']);
  });

  it('an outdated native addon fails opening a terminal with its own error code', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const problems: ServiceProblem[] = [];
    const { service: sessions } = service(home, {
      nativePath: resolve('node_modules/node-pty/prebuilds/darwin-arm64/pty.node'),
      problems,
    });
    await expect(open(sessions, 'stale1')).rejects.toMatchObject({
      code: 'native-addon-outdated',
      message: expect.stringContaining('rebuild it with `npm run build`') as unknown,
    });
    expect(problems).toEqual([
      {
        kind: 'unavailable',
        code: 'native-addon-outdated',
        message: expect.stringContaining('does not export peerUid') as unknown,
      },
    ]);
  });

  it('ending all sessions shuts a running daemon down', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { service: sessions, starts } = service(home);
    const result = await open(sessions, 'running1');
    const pid = (await sessions.connection()).daemonPid;
    await sessions.endAll();
    await waitForExit(pid);
    await waitForExit(result.attach.info.pid ?? 0);
    expect(starts()).toBe(1);
  });
});

describe('session service, round 2', () => {
  it('an attach the client gave up on is undone in the daemon (the PTY is not left paused)', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { service: sessions } = service(home, { requestTimeoutMs: 30 });
    // A session with a large screen history, so attaching takes longer than 30 ms.
    const client = await sessions.connection();
    await client.request(
      'create',
      {
        id: 'slow1',
        spec: {
          file: process.execPath,
          args: [
            '-e',
            "process.stdout.write('row of output\\r\\n'.repeat(200000));process.stdin.on('data',()=>process.stdout.write('more output\\r\\n'.repeat(200000)))",
          ],
          cwd: '/tmp',
          env: baseEnv(),
          cols: 120,
          rows: 30,
        },
        scrollback: 100_000,
      },
      { timeoutMs: 10_000 },
    );
    await waitFor(
      async () => (await client.request('info', { id: 'slow1' }, { timeoutMs: 10_000 })).foreground,
      { timeoutMs: 10_000 },
    );
    await waitFor(async () => {
      await sleep(300);
      return (await client.request('stats', {}, { timeoutMs: 10_000 })).pausedSessions === 0;
    });
    await expect(open(sessions, 'slow1')).rejects.toThrow(/timed out/);
    // More than the flow-control window of output: with a forgotten attachment nobody acks it.
    client.write('slow1', 'go\n');
    await sleep(1500);
    const stats = await client.request('stats', {}, { timeoutMs: 10_000 });
    expect(stats.pausedSessions).toBe(0);
  });

  it('opening a session whose create is still running attaches to it instead of failing', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { service: sessions } = service(home);
    const [first, second] = await Promise.all([open(sessions, 'twice1'), open(sessions, 'twice1')]);
    expect(first.attach.info.pid).toBe(second.attach.info.pid);
    expect([first.origin, second.origin].sort()).toEqual(['created', 'existing']);
  });

  it('snapshots left from a reboot that no layout shows are offered like running orphans', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { service: first } = service(home);
    await open(first, 'reboot1');
    await open(first, 'reboot2');
    const pid = (await first.connection()).daemonPid;
    process.kill(pid, 'SIGTERM');
    await waitForExit(pid);
    first.disconnect();
    // After the reboot no daemon runs yet.
    const { service: second, starts } = service(home);
    const orphans = await second.orphans(['reboot2']);
    expect(starts()).toBe(0);
    expect(orphans.map((o) => [o.id, o.status, o.pid, o.restored, o.cwd])).toEqual([
      ['reboot1', 'exited', null, true, '/private/tmp'],
    ]);
    // Opening it brings it back from its snapshot, as any terminal after a reboot.
    expect((await open(second, 'reboot1')).origin).toBe('restored');
    expect((await second.orphans(['reboot2'])).map((o) => [o.id, o.status])).toEqual([
      ['reboot1', 'running'],
    ]);
  });

  it('Quit and End All stops a session service of another version instead of leaving it', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { socket, runDir, sessionsDir } = homeLayout(home);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    writeFileSync(`${sessionsDir}/old1.json`, '{}');
    const old = spawn(process.execPath, ['-e', OLD_DAEMON, socket], {
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    cleanups.push(() => {
      old.kill('SIGKILL');
    });
    await new Promise<void>((resolve) => old.stdout.once('data', () => resolve()));
    const { service: sessions, starts } = service(home);
    await sessions.endAll();
    expect(starts()).toBe(0);
    await waitFor(() => old.exitCode !== null);
    expect(readdirSync(sessionsDir)).toEqual([]);
  });

  it('a restart the user agreed to shows progress and ends in a clear error when the old service stays', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { socket, runDir, sessionsDir } = homeLayout(home);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    const old = spawn(
      process.execPath,
      ['-e', OLD_DAEMON, socket, 'ignore', `${sessionsDir}/o.json`],
      {
        stdio: ['ignore', 'pipe', 'ignore'],
      },
    );
    cleanups.push(() => {
      old.kill('SIGKILL');
    });
    await new Promise<void>((resolve) => old.stdout.once('data', () => resolve()));
    noticesSeen.length = 0;
    const restartAnswers = { answer: true, asked: [] as string[] };
    const { service: sessions } = service(home, { restartAnswers, foreignStopWaitMs: 800 });
    await expect(open(sessions, 'stuck1')).rejects.toMatchObject({ code: 'service-mismatch' });
    expect(noticesSeen).toEqual(['notices.serviceRestarting', 'notices.serviceRestartFailed']);
  }, 30_000);

  it('End All waits for a slow old service and kills one that does not end', async () => {
    for (const mode of ['7000', 'ignore']) {
      const home = tempHome();
      cleanups.push(() => endDaemonIn(home));
      const { socket, runDir, sessionsDir } = homeLayout(home);
      mkdirSync(runDir, { recursive: true, mode: 0o700 });
      mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
      writeFileSync(`${sessionsDir}/old1.json`, '{}');
      // A slow one writes the snapshot of its session only seconds after SIGTERM.
      const old = spawn(
        process.execPath,
        ['-e', OLD_DAEMON, socket, mode, `${sessionsDir}/old2.json`],
        {
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
      cleanups.push(() => {
        old.kill('SIGKILL');
      });
      await new Promise<void>((resolve) => old.stdout.once('data', () => resolve()));
      const { service: sessions } = service(home, {
        foreignStopWaitMs: mode === 'ignore' ? 1500 : 30_000,
      });
      await sessions.endAll();
      expect(old.exitCode !== null || old.signalCode !== null, mode).toBe(true);
      await sleep(300);
      expect(readdirSync(sessionsDir), mode).toEqual([]);
    }
  }, 60_000);
});

/**
 * A daemon of an older protocol: rejects every hello, ends on SIGTERM. Arguments: socket, then
 * optionally a delay before it ends (writing a snapshot first, as a slow daemon does), or
 * `ignore` to not end on SIGTERM at all.
 */
const OLD_DAEMON = `
const net = require('node:net');
const fs = require('node:fs');
const socket = process.argv[1];
const frame = (message) => {
  const body = Buffer.from(JSON.stringify(message));
  const out = Buffer.alloc(5 + body.length);
  out.writeUInt32BE(1 + body.length, 0);
  out[4] = 1;
  body.copy(out, 5);
  return out;
};
const server = net.createServer((conn) => {
  conn.once('data', () => {
    conn.end(frame({ t: 'reject', reason: 'protocol-mismatch', protocol: 3, pid: process.pid }));
  });
});
server.listen(socket, () => process.stdout.write('ready\\n'));
const mode = process.argv[2];
process.on('SIGTERM', () => {
  if (mode === 'ignore') return;
  server.close();
  fs.rmSync(socket, { force: true });
  const delay = Number(mode ?? 0);
  setTimeout(() => {
    if (delay > 0) fs.writeFileSync(process.argv[3], '{}');
    process.exit(0);
  }, delay);
});
`;

describe('daemon turnover', () => {
  it('a client connecting while a daemon shuts down gets a fresh daemon, never the dying one', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { client: first } = await ensureDaemon(launchOptions(home));
    const oldPid = first.daemonPid;
    // Enough scrollback that the final snapshot takes a while.
    await first.request('create', {
      id: 'big1',
      spec: {
        file: '/bin/sh',
        args: ['-c', 'seq 1 60000; exec sleep 60'],
        cwd: '/tmp',
        env: baseEnv(),
        cols: 120,
        rows: 30,
      },
      scrollback: 100_000,
    });
    await waitFor(
      async () => (await first.request('info', { id: 'big1' })).foreground === 'sleep',
      {
        timeoutMs: 15_000,
      },
    );
    await first.request('shutdown', { endSessions: false });
    // The old daemon is now writing its snapshot; a new client must not join it.
    const { client: second, started } = await ensureDaemon(launchOptions(home));
    cleanups.push(() => {
      second.close();
    });
    expect(started).toBe(true);
    expect(second.daemonPid).not.toBe(oldPid);
    await second.request('create', {
      id: 'new1',
      spec: { file: '/bin/sh', args: [], cwd: '/tmp', env: baseEnv(), cols: 80, rows: 24 },
      scrollback: 100,
    });
    await waitForExit(oldPid, 15_000);
    first.close();
    expect((await second.request('info', { id: 'new1' })).status).toBe('running');
    expect(isAlive(second.daemonPid)).toBe(true);
  });

  it('the launcher retries a connection reset during turnover and then starts a daemon', async () => {
    const home = tempHome();
    cleanups.push(() => endDaemonIn(home));
    const { socket, runDir } = homeLayout(home);
    mkdirSync(runDir, { recursive: true, mode: 0o700 });
    // A daemon going away: it resets the first connections, then its socket disappears.
    let resets = 0;
    const dying = createServer((conn: Socket) => {
      resets += 1;
      conn.destroy();
      if (resets === 2) dying.close();
    });
    await new Promise<void>((resolve) => dying.listen(socket, resolve));
    const { client, started } = await ensureDaemon(launchOptions(home));
    cleanups.push(() => {
      client.close();
    });
    expect(resets).toBe(2);
    expect(started).toBe(true);
    expect(await client.request('list', {})).toEqual([]);
  });

  it('connectDaemon returns null when no daemon runs and never starts one', async () => {
    const home = tempHome();
    cleanups.push(() => {
      rmSync(home, { recursive: true, force: true });
    });
    expect(await connectDaemon(homeLayout(home).socket)).toBeNull();
    expect(existsSync(homeLayout(home).socket)).toBe(false);
    await expect(DaemonClient.connect(homeLayout(home).socket)).rejects.toThrow();
  });
});
