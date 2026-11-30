import { spawnSync } from 'node:child_process';
import { lstatSync, mkdirSync, rmSync, statSync, symlinkSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  DaemonClient,
  DaemonConnectionError,
  ProtocolMismatchError,
} from '../../src/daemon/client';
import { DaemonStartError, startDaemon } from '../../src/daemon/launch';
import { createFileLogger } from '../../src/daemon/log';
import { loadNative } from '../../src/daemon/native';
import { createDaemon } from '../../src/daemon/server';
import { encodeDataFrame, encodeJsonFrame, FrameDecoder } from '../../src/shared/protocol/frames';
import { PROTOCOL_VERSION } from '../../src/shared/protocol/messages';
import { homeLayout } from '../../src/shared/protocol/paths';
import {
  DAEMON_SCRIPT,
  NATIVE_PATH,
  createArgs,
  isAlive,
  startTestDaemon,
  tempHome,
  waitFor,
  type TestDaemon,
} from './helpers/daemon';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function daemon(): Promise<TestDaemon> {
  const d = await startTestDaemon();
  cleanups.push(() => d.cleanup());
  return d;
}

/** Opens a raw socket and returns every server message it receives until close. */
function raw(
  socketPath: string,
): Promise<{ socket: Socket; messages: unknown[]; closed: Promise<void> }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    const decoder = new FrameDecoder();
    const messages: unknown[] = [];
    const closed = new Promise<void>((r) => socket.once('close', () => r()));
    socket.on('data', (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) if (frame.kind === 1) messages.push(frame.message);
    });
    socket.on('error', () => undefined);
    socket.once('connect', () => resolve({ socket, messages, closed }));
    socket.once('error', reject);
  });
}

describe('handshake and socket', () => {
  it('accepts a matching protocol and reports the daemon pid', async () => {
    const d = await daemon();
    expect(d.pid).toBeGreaterThan(0);
    expect(isAlive(d.pid)).toBe(true);
    const stats = await d.client.request('stats', {});
    expect(stats).toMatchObject({
      pid: d.pid,
      protocol: PROTOCOL_VERSION,
      sessions: 0,
      clients: 1,
    });
  });

  it('rejects a protocol mismatch cleanly', async () => {
    const d = await daemon();
    const error = await DaemonClient.connect(homeLayout(d.home).socket, {
      protocol: PROTOCOL_VERSION + 1,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ProtocolMismatchError);
    expect((error as ProtocolMismatchError).daemonProtocol).toBe(PROTOCOL_VERSION);
    expect((error as ProtocolMismatchError).daemonPid).toBe(d.pid);
    expect((await d.client.request('stats', {})).pid).toBe(d.pid);
  });

  it('rejects a connection whose first frame is not hello', async () => {
    const d = await daemon();
    for (const first of [
      encodeJsonFrame({ t: 'req', rid: 1, op: 'list', args: {} }),
      encodeDataFrame('abc', Buffer.from('ls\n')),
      encodeJsonFrame({ t: 'hello', protocol: 'one', client: 'x' }),
    ]) {
      const { socket, messages, closed } = await raw(homeLayout(d.home).socket);
      socket.write(first);
      await closed;
      expect(messages).toEqual([
        { t: 'reject', reason: 'bad-hello', protocol: PROTOCOL_VERSION, pid: d.pid },
      ]);
    }
    expect((await d.client.request('list', {})).length).toBe(0);
  });

  it('creates the socket 0600 inside a 0700 run directory', async () => {
    const d = await daemon();
    const layout = homeLayout(d.home);
    expect(lstatSync(layout.socket).isSocket()).toBe(true);
    expect(statSync(layout.socket).mode & 0o777).toBe(0o600);
    expect(statSync(layout.runDir).mode & 0o777).toBe(0o700);
  });

  it('repairs a too-permissive run directory and replaces a stale socket', async () => {
    const home = tempHome();
    const layout = homeLayout(home);
    mkdirSync(layout.runDir, { mode: 0o755 });
    // A bound but never listening socket: connecting to it fails like a crashed daemon's socket.
    const bind = spawnSync('python3', [
      '-c',
      `import socket; socket.socket(socket.AF_UNIX).bind(${JSON.stringify(layout.socket)})`,
    ]);
    expect(bind.status).toBe(0);
    expect(lstatSync(layout.socket).isSocket()).toBe(true);
    const d = await startTestDaemon({ home });
    cleanups.push(() => d.cleanup());
    expect(statSync(layout.runDir).mode & 0o777).toBe(0o700);
    expect((await d.client.request('stats', {})).pid).toBe(d.pid);
  });

  it('refuses a symlinked run directory', async () => {
    const home = tempHome();
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    mkdirSync(`${home}/elsewhere`, { mode: 0o700 });
    symlinkSync(`${home}/elsewhere`, homeLayout(home).runDir);
    await expect(
      startDaemon({
        execPath: process.execPath,
        script: DAEMON_SCRIPT,
        home,
        nativePath: NATIVE_PATH,
        runAsNode: false,
      }),
    ).rejects.toThrow(/must be a real directory/);
  });

  it('refuses a socket path that is too long', async () => {
    const home = `${tempHome()}/${'x'.repeat(90)}`;
    cleanups.push(() =>
      rmSync(home.slice(0, home.lastIndexOf('/')), { recursive: true, force: true }),
    );
    await expect(
      startDaemon({
        execPath: process.execPath,
        script: DAEMON_SCRIPT,
        home,
        nativePath: NATIVE_PATH,
        runAsNode: false,
      }),
    ).rejects.toThrow(/socket path is too long/);
  });

  it('an outdated native addon fails the start with a code, the missing functions and the fix', async () => {
    // node-pty's addon is a loadable Node-API module without any of vtnative's functions.
    const foreign = resolve('node_modules/node-pty/prebuilds/darwin-arm64/pty.node');
    for (const packaged of [false, true]) {
      const home = tempHome();
      cleanups.push(() => rmSync(home, { recursive: true, force: true }));
      const error: unknown = await startDaemon({
        execPath: process.execPath,
        script: DAEMON_SCRIPT,
        home,
        nativePath: foreign,
        runAsNode: false,
        packaged,
      }).then(
        () => null,
        (reason: unknown) => reason,
      );
      if (!(error instanceof DaemonStartError)) throw new Error(`unexpected: ${String(error)}`);
      expect(error.code).toBe(packaged ? 'native-addon-damaged' : 'native-addon-outdated');
      expect(error.message).toContain(
        'does not export peerUid, processCwd, foregroundPgid, trashItem, copyXattrs, fileFlags, setFileFlags',
      );
      expect(error.message).toContain(
        packaged ? 'reinstall vTerminal' : 'rebuild it with `npm run build` (or `npm ci`)',
      );
    }
  });

  it('a second start finds the running daemon and exits', async () => {
    const d = await daemon();
    await startDaemon({
      execPath: process.execPath,
      script: DAEMON_SCRIPT,
      home: d.home,
      nativePath: NATIVE_PATH,
      runAsNode: false,
    });
    const stats = await d.client.request('stats', {});
    expect(stats.pid).toBe(d.pid);
  });

  it('drops connections from another uid (in-process daemon)', async () => {
    const home = tempHome();
    const native = loadNative(NATIVE_PATH);
    let exited = false;
    const make = (getPeerUid?: () => number) =>
      createDaemon({
        home,
        native,
        logger: createFileLogger({ file: homeLayout(home).daemonLog, maxBytes: 100_000 }),
        version: 'test',
        idleMs: 60_000,
        snapshotIntervalMs: 60_000,
        onExit: () => {
          exited = true;
        },
        ...(getPeerUid ? { getPeerUid } : {}),
      });
    const foreign = make(() => (process.getuid?.() ?? 0) + 1);
    expect(await foreign.start()).toBe('listening');
    const error = await DaemonClient.connect(homeLayout(home).socket).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DaemonConnectionError);
    foreign.close();

    // The real getpeereid path accepts our own uid and serves sessions in-process too.
    const own = make();
    cleanups.push(async () => {
      await own.terminateAll(500);
      own.close();
      rmSync(home, { recursive: true, force: true });
    });
    expect(await own.start()).toBe('listening');
    const client = await DaemonClient.connect(homeLayout(home).socket);
    cleanups.push(() => client.close());
    const info = await client.request('create', createArgs('/bin/sh', ['-c', 'exit 0']));
    expect(info.status).toBe('running');
    await waitFor(async () => (await client.request('info', { id: info.id })).status === 'exited');
    expect(exited).toBe(false);
  });
});
