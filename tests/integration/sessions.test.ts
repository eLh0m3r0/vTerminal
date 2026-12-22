import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonRequestError } from '../../src/daemon/client';
import { homeLayout } from '../../src/shared/protocol/paths';
import {
  baseEnv,
  createArgs,
  isAlive,
  startTestDaemon,
  waitFor,
  waitForExit,
  type TestDaemon,
} from './helpers/daemon';

const cleanups: (() => Promise<void> | void)[] = [];

/** Text of a serialized screen without its escape sequences (SGR, cursor moves, modes). */
const stripAnsi = (text: string): string => text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function daemon(): Promise<TestDaemon> {
  const d = await startTestDaemon();
  cleanups.push(() => d.cleanup());
  return d;
}

async function shell(d: TestDaemon, cwd = '/tmp') {
  const args = createArgs('/bin/sh', [], { cwd });
  const info = await d.client.request('create', args);
  await d.recorder.attach(info.id);
  await d.recorder.waitForText(info.id, 'PROMPT> ');
  return info;
}

async function code(promise: Promise<unknown>): Promise<string> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(DaemonRequestError);
  return (error as DaemonRequestError).code;
}

describe('session lifecycle', () => {
  it('creates, lists and describes a session', async () => {
    const d = await daemon();
    const info = await shell(d);
    expect(info).toMatchObject({
      file: '/bin/sh',
      cols: 80,
      rows: 24,
      status: 'running',
      restored: false,
    });
    expect(info.pid).toBeGreaterThan(0);
    expect(isAlive(info.pid ?? 0)).toBe(true);
    const list = await d.client.request('list', {});
    expect(list.map((s) => s.id)).toEqual([info.id]);
    expect((await d.client.request('info', { id: info.id })).pid).toBe(info.pid);
  });

  it('reports an animated title a few times a second, and always the last one', async () => {
    const d = await daemon();
    const info = await shell(d);
    const titles = (): string[] => [
      ...new Set(
        d.recorder.events.flatMap((e) =>
          e.type === 'info' && e.info.title.startsWith('spin') ? [e.info.title] : [],
        ),
      ),
    ];
    const started = performance.now();
    d.client.write(
      info.id,
      "i=0; while [ $i -lt 60 ]; do printf '\\033]0;spin-%s\\007' $i; i=$((i+1)); sleep 0.02; done; printf '\\033]0;spin-last\\007'\n",
    );
    await waitFor(() => titles().includes('spin-last'), { timeoutMs: 20_000 });
    const elapsed = performance.now() - started;
    // Every 250 ms, plus the refreshes once a second that output causes anyway.
    expect(titles().length).toBeLessThanOrEqual(elapsed / 250 + elapsed / 1000 + 3);
    expect(titles().length).toBeLessThan(60);
  });

  it('reports precise errors', async () => {
    const d = await daemon();
    const args = createArgs('/bin/sh', ['-c', 'sleep 5']);
    await d.client.request('create', args);
    expect(await code(d.client.request('create', args))).toBe('exists');
    expect(await code(d.client.request('info', { id: 'missing' }))).toBe('not-found');
    expect(
      await code(d.client.request('create', createArgs('/bin/sh', [], { cwd: '/does/not/exist' }))),
    ).toBe('spawn-failed');
    expect(await code(d.client.request('create', createArgs('/etc/hosts', [])))).toBe(
      'spawn-failed',
    );
    // Arguments are validated by the daemon, not trusted from the client.
    expect(await code(d.client.request('resize', { id: args.id, cols: 0, rows: 10 }))).toBe(
      'bad-request',
    );
    expect(await code(d.client.request('create', { ...args, id: 'bad/id' }))).toBe('bad-request');
  });

  it('passes the environment exactly (plus the PWD and TERM node-pty always sets)', async () => {
    const d = await daemon();
    // (A screen cannot show trailing blanks: no value here ends in one.)
    const env = baseEnv({ ONLY_THIS: 'yes', 'WITH SPACE': 'a b=c', PS1: 'PROMPT>' });
    const args = createArgs('/usr/bin/env', [], { env, cwd: '/tmp' });
    await d.client.request('create', args);
    // env may finish before any attach: read its whole output from the snapshot afterwards.
    await d.recorder.waitForEvent('exit', (e) => e.id === args.id);
    const { snapshot } = await d.client.request('attach', { id: args.id });
    const lines = stripAnsi(snapshot)
      .split('\r\n')
      .map((line) => line.trimEnd())
      .filter(Boolean)
      .sort();
    const expected = Object.entries({ ...env, PWD: '/tmp' })
      .map(([k, val]) => `${k}=${val}`)
      .sort();
    expect(lines).toEqual(expected);
  });

  it('resizes the pty', async () => {
    const d = await daemon();
    const info = await shell(d);
    await d.client.request('resize', { id: info.id, cols: 132, rows: 41 });
    expect(await d.client.request('info', { id: info.id })).toMatchObject({ cols: 132, rows: 41 });
    d.client.write(info.id, 'stty size\n');
    await d.recorder.waitForText(info.id, '41 132');
  });

  it('reports exit codes and signals, keeps exited sessions until killed', async () => {
    const d = await daemon();
    const exiting = createArgs('/bin/sh', ['-c', 'exit 3']);
    await d.client.request('create', exiting);
    const exit = await d.recorder.waitForEvent('exit', (e) => e.id === exiting.id);
    expect(exit).toMatchObject({ exitCode: 3, exitSignal: null });
    const exited = await d.client.request('info', { id: exiting.id });
    expect(exited).toMatchObject({ status: 'exited', exitCode: 3 });
    d.client.write(exiting.id, 'ignored\n');
    expect(await code(d.client.request('signal', { id: exiting.id, signal: 'SIGINT' }))).toBe(
      'not-running',
    );

    const sleeper = createArgs('/bin/sleep', ['30']);
    const info = await d.client.request('create', sleeper);
    await d.client.request('signal', { id: sleeper.id, signal: 'SIGTERM' });
    const killed = await d.recorder.waitForEvent('exit', (e) => e.id === sleeper.id);
    expect(killed).toMatchObject({ exitCode: null, exitSignal: 15 });
    await waitForExit(info.pid ?? 0);
  });

  it('kill ends the process, deletes the snapshot and emits removed', async () => {
    const d = await daemon();
    const info = await shell(d);
    // Run a foreground job that ignores nothing: SIGHUP must reach it too.
    d.client.write(info.id, 'sleep 60\n');
    await waitFor(
      async () => (await d.client.request('info', { id: info.id })).foreground === 'sleep',
    );
    await d.client.request('shutdown', { endSessions: false }).catch(() => undefined);
    // shutdown(false) wrote a snapshot before exiting; restart and kill to verify removal.
    await waitForExit(d.pid);
    const snapshotFile = `${homeLayout(d.home).sessionsDir}/${info.id}.json`;
    expect(existsSync(snapshotFile)).toBe(true);
    await waitForExit(info.pid ?? 0);

    const d2 = await startTestDaemon({ home: d.home });
    cleanups.push(() => d2.cleanup());
    const args = createArgs('/bin/sh', []);
    const again = await d2.client.request('create', {
      ...args,
      id: info.id,
      restore: { banner: 'restored' },
    });
    d2.client.write(again.id, 'sleep 60\n');
    await waitFor(
      async () => (await d2.client.request('info', { id: again.id })).foreground === 'sleep',
    );
    await d2.client.request('kill', { id: again.id });
    await d2.recorder.waitForEvent('removed', (e) => e.id === again.id);
    expect(isAlive(again.pid ?? 0)).toBe(false);
    expect(existsSync(snapshotFile)).toBe(false);
    expect(await d2.client.request('list', {})).toEqual([]);
  });
});

describe('session info and events', () => {
  it('tracks cwd from OSC 7, title, last command exit and bell', async () => {
    const d = await daemon();
    const info = await shell(d);
    d.client.write(info.id, "printf '\\033]7;file://localhost/tmp/a%%20b\\007'\n");
    await d.recorder.waitForEvent(
      'info',
      (e) => e.info.id === info.id && e.info.cwd === '/tmp/a b',
    );
    d.client.write(info.id, "printf '\\033]0;My Title\\007\\033]133;D;3\\007'\n");
    await d.recorder.waitForEvent(
      'info',
      (e) => e.info.title === 'My Title' && e.info.lastCommandExit === 3,
    );
    d.client.write(info.id, "printf '\\007'\n");
    await d.recorder.waitForEvent('bell', (e) => e.id === info.id);
    expect(d.recorder.events.some((e) => e.type === 'activity' && e.id === info.id)).toBe(true);
  });

  it('falls back to the process cwd without shell integration and reports the foreground process', async () => {
    const d = await daemon();
    const dir = realpathSync(mkdtempSync('/tmp/vtd-cwd-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const info = await shell(d, dir);
    const shellName = (await d.client.request('info', { id: info.id })).foreground;
    expect(shellName).toMatch(/sh$/);
    expect((await d.client.request('info', { id: info.id })).cwd).toBe(dir);
    d.client.write(info.id, 'cd /usr\n');
    await waitFor(async () => (await d.client.request('info', { id: info.id })).cwd === '/usr');
    expect((await d.client.request('info', { id: info.id })).foreground).toBe(shellName);
    d.client.write(info.id, 'sleep 30\n');
    await waitFor(
      async () => (await d.client.request('info', { id: info.id })).foreground === 'sleep',
    );
    d.client.write(info.id, '\x03');
    await waitFor(
      async () => (await d.client.request('info', { id: info.id })).foreground === shellName,
    );
  });

  it('only subscribed clients receive events', async () => {
    const d = await daemon();
    const quiet = await d.connect();
    const received: unknown[] = [];
    quiet.onEvent((e) => received.push(e));
    const args = createArgs('/bin/sh', ['-c', 'exit 0']);
    await quiet.request('create', args);
    await d.recorder.waitForEvent('exit', (e) => e.id === args.id);
    expect(received).toEqual([]);
  });
});
