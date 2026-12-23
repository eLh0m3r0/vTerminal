/**
 * A session that keeps printing is not rewritten to disk every interval: only once it is quiet,
 * or when its last snapshot is five intervals old. The sessions' clock moves only by hand here, so
 * how fast the machine runs the shell decides nothing.
 */
import { existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { DaemonClient } from '../../src/daemon/client';
import { createFileLogger } from '../../src/daemon/log';
import { loadNative } from '../../src/daemon/native';
import { createDaemon } from '../../src/daemon/server';
import { homeLayout } from '../../src/shared/protocol/paths';
import { NATIVE_PATH, createArgs, tempHome, waitFor } from './helpers/daemon';

const INTERVAL_MS = 120;

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

it('a session that keeps printing is written only once quiet or when its snapshot is old', async () => {
  const home = tempHome();
  const { socket, daemonLog, sessionsDir } = homeLayout(home);
  let clock = 0;
  const daemon = createDaemon({
    home,
    native: loadNative(NATIVE_PATH),
    logger: createFileLogger({ file: daemonLog, maxBytes: 100_000 }),
    version: 'test',
    idleMs: 60_000,
    snapshotIntervalMs: INTERVAL_MS,
    monotonic: () => clock,
    onExit: () => undefined,
  });
  cleanups.push(async () => {
    await daemon.terminateAll(500);
    daemon.close();
    rmSync(home, { recursive: true, force: true });
  });
  expect(await daemon.start()).toBe('listening');
  const client = await DaemonClient.connect(socket);
  cleanups.push(() => client.close());
  const stop = join(home, 'stop');
  const args = createArgs('/bin/sh', [
    '-c',
    'until [ -e "$0" ]; do echo tick; sleep 0.02; done; echo all-done; exec cat',
    stop,
  ]);
  await client.request('create', args);
  const file = join(sessionsDir, `${args.id}.json`);
  const written = (): number => (existsSync(file) ? statSync(file).mtimeMs : 0);
  await waitFor(() => written() > 0, { what: 'the first snapshot' });

  // It prints on through many intervals: nothing is written.
  const first = written();
  await sleep(INTERVAL_MS * 5);
  expect(written()).toBe(first);

  // The snapshot is five intervals old: written once, though it still prints.
  clock = INTERVAL_MS * 5;
  await waitFor(() => written() > first, { what: 'the snapshot that was due' });
  const second = written();
  await sleep(INTERVAL_MS * 5);
  expect(written()).toBe(second);

  // Quiet: written with everything it printed (each look lets a little time pass).
  writeFileSync(stop, '');
  await waitFor(
    () => {
      clock += 1;
      return readFileSync(file, 'utf8').includes('all-done');
    },
    { what: 'the snapshot of the quiet session' },
  );
});
