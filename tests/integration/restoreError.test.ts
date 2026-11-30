/**
 * The daemon's RestoreError branch (round 2 leftover): a snapshot that reads fine but cannot be
 * replayed is set aside, the session starts fresh in a new shell, and the user gets told (the
 * session reports restored=false). In-process daemon, with the replay made to fail.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { DaemonClient } from '../../src/daemon/client';
import { createFileLogger } from '../../src/daemon/log';
import { loadNative } from '../../src/daemon/native';
import { createDaemon } from '../../src/daemon/server';
import { RestoreError, Session } from '../../src/daemon/session';
import { homeLayout } from '../../src/shared/protocol/paths';
import { NATIVE_PATH, createArgs, tempHome } from './helpers/daemon';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

it('a snapshot whose replay fails is set aside and the session starts fresh', async () => {
  const home = tempHome();
  const { sessionsDir, socket, daemonLog } = homeLayout(home);
  mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
  const serialized = 'old screen\r\n';
  const header = {
    version: 2,
    id: 'replay1',
    savedAt: 1,
    cwd: '/tmp',
    file: '/bin/cat',
    cols: 80,
    rows: 24,
    title: '',
    bytes: Buffer.byteLength(serialized),
  };
  writeFileSync(`${sessionsDir}/replay1.json`, `${JSON.stringify(header)}\n${serialized}`);
  const create = Session.create.bind(Session);
  const spy = vi
    .spyOn(Session, 'create')
    .mockImplementation((args, deps, restore) =>
      restore
        ? Promise.reject(new RestoreError('replaying the snapshot failed: test'))
        : create(args, deps, restore),
    );
  const daemon = createDaemon({
    home,
    native: loadNative(NATIVE_PATH),
    logger: createFileLogger({ file: daemonLog, maxBytes: 100_000 }),
    version: 'test',
    idleMs: 60_000,
    snapshotIntervalMs: 60_000,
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
  const info = await client.request('create', {
    ...createArgs('/bin/cat', []),
    id: 'replay1',
    restore: { banner: '-- restored --' },
  });
  expect(spy).toHaveBeenCalledTimes(2);
  expect(info.restored).toBe(false);
  expect(info.status).toBe('running');
  expect(existsSync(`${sessionsDir}/replay1.json.bad`)).toBe(true);
  expect(existsSync(`${sessionsDir}/replay1.json`)).toBe(false);
  // Ending the session takes the set-aside snapshot with it (round 3 N12).
  await client.request('kill', { id: 'replay1' });
  expect(existsSync(`${sessionsDir}/replay1.json.bad`)).toBe(false);
});
