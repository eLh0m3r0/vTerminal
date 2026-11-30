/**
 * Round 3 N14: the daemon's throttles (activity, info refresh, notifications) run on a monotonic
 * clock. With the wall clock set back an hour, a session must not go quiet for an hour.
 */
import { rmSync } from 'node:fs';
import { afterEach, expect, it } from 'vitest';
import { DaemonClient } from '../../src/daemon/client';
import { createFileLogger } from '../../src/daemon/log';
import { loadNative } from '../../src/daemon/native';
import { createDaemon } from '../../src/daemon/server';
import type { DaemonEvent } from '../../src/shared/protocol/messages';
import { homeLayout } from '../../src/shared/protocol/paths';
import { NATIVE_PATH, createArgs, tempHome, waitFor } from './helpers/daemon';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

it('a wall clock set back does not silence activity', async () => {
  const home = tempHome();
  const { socket, daemonLog } = homeLayout(home);
  // The wall clock jumps back an hour as soon as the first output was seen.
  let offset = 0;
  const daemon = createDaemon({
    home,
    native: loadNative(NATIVE_PATH),
    logger: createFileLogger({ file: daemonLog, maxBytes: 100_000 }),
    version: 'test',
    idleMs: 60_000,
    snapshotIntervalMs: 60_000,
    now: () => Date.now() + offset,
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
  const activity: number[] = [];
  client.onEvent((event: DaemonEvent) => {
    if (event.type !== 'activity') return;
    activity.push(Date.now());
    offset = -3_600_000;
  });
  await client.request('subscribe', {});
  await client.request(
    'create',
    createArgs('/bin/sh', ['-c', 'echo a; sleep 1.3; echo b; sleep 1.3; echo c; sleep 5']),
  );
  // Output 1.3 s apart, each past the 1 s throttle: three activity events, not one.
  await waitFor(() => activity.length >= 3, { timeoutMs: 15_000, what: 'activity after the jump' });
});
