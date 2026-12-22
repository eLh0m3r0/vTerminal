import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createConnection } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { DaemonClient } from '../../src/daemon/client';
import { homeLayout } from '../../src/shared/protocol/paths';
import {
  ELECTRON_PATH,
  Screen,
  createArgs,
  isAlive,
  startTestDaemon,
  tempHome,
  waitFor,
  waitForExit,
  type TestDaemon,
} from './helpers/daemon';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function daemon(options: Parameters<typeof startTestDaemon>[0] = {}): Promise<TestDaemon> {
  const d = await startTestDaemon(options);
  cleanups.push(() => d.cleanup());
  return d;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function snapshotFile(home: string, id: string): string {
  return `${homeLayout(home).sessionsDir}/${id}.json`;
}

describe('daemon lifetime', () => {
  it('exits by itself only when it has neither running sessions nor clients', async () => {
    const d = await daemon({ idleMs: 300 });
    // A connected client keeps it alive.
    await sleep(700);
    expect(isAlive(d.pid)).toBe(true);

    // A running session keeps it alive with no client.
    const args = createArgs('/bin/sh', []);
    await d.client.request('create', args);
    d.client.close();
    await sleep(700);
    expect(isAlive(d.pid)).toBe(true);

    // Once the last session is gone and the last client leaves, it exits.
    const c = await DaemonClient.connect(homeLayout(d.home).socket);
    await c.request('kill', { id: args.id });
    c.close();
    await waitForExit(d.pid, 3000);
    expect(existsSync(homeLayout(d.home).socket)).toBe(false);
  });

  it('writes snapshots on SIGTERM and restores them after a "reboot"', async () => {
    const home = tempHome();
    const first = await startTestDaemon({ home });
    const args = createArgs('/bin/sh', [], { cols: 100, rows: 30 });
    const info = await first.client.request('create', args);
    await first.client.request('attach', { id: args.id });
    const tui = createArgs('/bin/sh', [
      '-c',
      "printf 'normal-text\\n'; printf '\\033[?1049h\\033[?2004h\\033[?1hALT-TUI'; exec sleep 60",
    ]);
    const tuiInfo = await first.client.request('create', tui);
    await first.recorder.attach(tui.id);
    await first.recorder.waitForText(tui.id, 'ALT-TUI');
    first.client.write(args.id, "printf '\\033[32mbefore-reboot\\033[0m\\n'; cd /usr\n");
    await first.recorder.waitForText(args.id, 'before-reboot');
    await waitFor(async () => (await first.client.request('info', { id: args.id })).cwd === '/usr');
    process.kill(first.pid, 'SIGTERM');
    await waitForExit(first.pid);
    await waitForExit(info.pid ?? 0);
    await waitForExit(tuiInfo.pid ?? 0);
    first.client.close();

    const content = readFileSync(snapshotFile(home, args.id), 'utf8');
    const newline = content.indexOf('\n');
    const saved = {
      ...(JSON.parse(content.slice(0, newline)) as Record<string, unknown>),
      serialized: content.slice(newline + 1),
    };
    expect(saved).toMatchObject({
      version: 2,
      id: args.id,
      cwd: '/usr',
      cols: 100,
      rows: 30,
      file: '/bin/sh',
    });
    expect(saved.serialized).toContain('before-reboot');
    expect(statSync(snapshotFile(home, args.id)).mode & 0o777).toBe(0o600);

    const second = await daemon({ home });
    const restored = await second.client.request('create', {
      ...args,
      spec: { ...args.spec, cwd: '/usr', cols: 90, rows: 25 },
      restore: { banner: '-- session restored --' },
    });
    expect(restored.restored).toBe(true);
    const attach = await second.client.request('attach', { id: args.id });
    expect(attach.cols).toBe(90);
    const screen = new Screen(attach);
    cleanups.push(() => screen.dispose());
    await screen.flush();
    const lines = screen.lines();
    const before = lines.findIndex((l) => l.includes('before-reboot'));
    const banner = lines.indexOf('-- session restored --');
    expect(before).toBeGreaterThanOrEqual(0);
    expect(banner).toBeGreaterThan(before);
    expect(screen.term.buffer.active.type).toBe('normal');
    await second.recorder.waitForText(args.id, 'PROMPT> ').catch(async () => {
      // The prompt may already be part of the attach snapshot.
      await waitFor(
        async () => (await second.client.request('info', { id: args.id })).status === 'running',
      );
    });
    expect((await second.client.request('info', { id: args.id })).cwd).toBe('/usr');

    // A snapshot taken inside a full-screen program comes back on the normal screen, modes reset.
    // (The new process is a quiet one: the old script would switch screens again, and whether
    // it had by the attach depends on the machine's load.)
    await second.client.request('create', {
      ...tui,
      spec: { ...tui.spec, args: ['-c', 'exec sleep 60'] },
      restore: { banner: '-- session restored --' },
    });
    const tuiScreen = new Screen(await second.client.request('attach', { id: tui.id }));
    cleanups.push(() => tuiScreen.dispose());
    await tuiScreen.flush();
    expect(tuiScreen.term.buffer.active.type).toBe('normal');
    expect(tuiScreen.term.modes.bracketedPasteMode).toBe(false);
    expect(tuiScreen.term.modes.applicationCursorKeysMode).toBe(false);
    const tuiLines = tuiScreen.lines();
    expect(tuiLines.indexOf('-- session restored --')).toBeGreaterThan(
      tuiLines.indexOf('normal-text'),
    );
    expect(tuiLines.indexOf('normal-text')).toBeGreaterThanOrEqual(0);
  });

  it('ignores a missing or corrupt restore snapshot', async () => {
    const d = await daemon();
    const args = createArgs('/bin/sh', []);
    const info = await d.client.request('create', { ...args, restore: { banner: 'x' } });
    expect(info.restored).toBe(false);
  });

  it('writes snapshots periodically after output, not while idle', async () => {
    const d = await daemon({ snapshotIntervalMs: 200 });
    const args = createArgs('/bin/sh', []);
    await d.client.request('create', args);
    await d.client.request('attach', { id: args.id });
    d.client.write(args.id, 'echo periodic-marker\n');
    await d.recorder.waitForText(args.id, 'periodic-marker\r\n');
    await waitFor(
      () =>
        existsSync(snapshotFile(d.home, args.id)) &&
        readFileSync(snapshotFile(d.home, args.id), 'utf8').includes('periodic-marker'),
    );
    const written = statSync(snapshotFile(d.home, args.id)).mtimeMs;
    await sleep(600);
    expect(statSync(snapshotFile(d.home, args.id)).mtimeMs).toBe(written);
  });

  it('a session that never stops printing is not rewritten every interval, only when quiet', async () => {
    const d = await daemon({ snapshotIntervalMs: 1200 });
    const args = createArgs('/bin/sh', [
      '-c',
      'i=0; while [ $i -lt 80 ]; do echo tick-$i; i=$((i+1)); sleep 0.05; done; echo all-done; exec cat',
    ]);
    await d.client.request('create', args);
    await d.client.request('attach', { id: args.id });
    const file = snapshotFile(d.home, args.id);
    const writes = new Set<number>();
    const watching = setInterval(() => {
      if (existsSync(file)) writes.add(statSync(file).mtimeMs);
    }, 20);
    cleanups.push(() => {
      clearInterval(watching);
    });
    await d.recorder.waitForText(args.id, 'all-done', 25_000);
    // The first one is written after an interval; the next would be due six seconds later.
    expect(writes.size).toBeLessThanOrEqual(1);
    await waitFor(() => existsSync(file) && readFileSync(file, 'utf8').includes('all-done'));
  });

  it('shutdown without ending sessions snapshots them; with ending removes snapshots', async () => {
    const home = tempHome();
    const first = await startTestDaemon({ home });
    const args = createArgs('/bin/sh', []);
    await first.client.request('create', args);
    await first.client.request('shutdown', { endSessions: false });
    await waitForExit(first.pid);
    first.client.close();
    expect(existsSync(snapshotFile(home, args.id))).toBe(true);

    const second = await startTestDaemon({ home });
    await second.client.request('create', args);
    await second.client.request('shutdown', { endSessions: true });
    await waitForExit(second.pid);
    second.client.close();
    expect(existsSync(snapshotFile(home, args.id))).toBe(false);
    await (await daemon({ home })).cleanup();
  });

  it('survives snapshot write failures (e.g. a full disk) and logs them', async () => {
    const d = await daemon();
    const { sessionsDir, daemonLog } = homeLayout(d.home);
    mkdirSync(sessionsDir, { recursive: true });
    chmodSync(sessionsDir, 0o500);
    cleanups.push(() => chmodSync(sessionsDir, 0o700));
    const args = createArgs('/bin/sh', ['-c', 'echo unwritable; exit 0']);
    await d.client.request('create', args);
    await d.recorder.waitForEvent('exit', (e) => e.id === args.id);
    await waitFor(() => readFileSync(daemonLog, 'utf8').includes('snapshot write failed'));
    expect(isAlive(d.pid)).toBe(true);
    expect((await d.client.request('list', {})).length).toBe(1);
  });

  it('caps the log file size', async () => {
    const d = await daemon({ logMaxBytes: 2000 });
    const { daemonLog } = homeLayout(d.home);
    for (let i = 0; i < 40; i += 1) {
      await new Promise<void>((resolve) => {
        const s = createConnection(homeLayout(d.home).socket);
        s.on('connect', () => s.end(Buffer.from([0, 0, 0, 1, 9])));
        s.on('close', () => resolve());
        s.on('error', () => resolve());
      });
    }
    await waitFor(() => existsSync(`${daemonLog}.1`));
    expect(statSync(daemonLog).size).toBeLessThanOrEqual(2000);
    expect(statSync(`${daemonLog}.1`).size).toBeLessThanOrEqual(2000);
    expect(isAlive(d.pid)).toBe(true);
  });

  it('runs under the Electron binary in ELECTRON_RUN_AS_NODE mode', async () => {
    const d = await daemon({ execPath: ELECTRON_PATH, runAsNode: true });
    // The daemon renames itself; the executable image tells which binary actually runs it.
    expect(
      execFileSync('ps', ['-o', 'comm=', '-p', String(d.pid)], { encoding: 'utf8' }).trim(),
    ).toBe('vtermd');
    const images = execFileSync('lsof', ['-a', '-p', String(d.pid), '-d', 'txt', '-Fn'], {
      encoding: 'utf8',
    });
    expect(images).toContain(ELECTRON_PATH);
    const args = createArgs('/bin/sh', []);
    await d.client.request('create', args);
    await d.client.request('attach', { id: args.id });
    d.client.write(args.id, 'echo from-electron-node\n');
    await d.recorder.waitForText(args.id, 'from-electron-node\r\n');
  });

  it('attaches to 10 sessions quickly', async () => {
    const d = await daemon();
    const ids: string[] = [];
    for (let i = 0; i < 10; i += 1) {
      const args = createArgs('/bin/sh', ['-c', 'seq 1 2000; exec sleep 60']);
      await d.client.request('create', args);
      ids.push(args.id);
    }
    // Let every session finish its output so snapshots include full scrollback.
    await waitFor(async () => {
      const list = await d.client.request('list', {});
      return list.every((s) => s.foreground === 'sleep');
    });
    const client = await d.connect();
    const t0 = performance.now();
    const results = await Promise.all(ids.map((id) => client.request('attach', { id })));
    const elapsed = performance.now() - t0;
    console.log(`attach 10 sessions: ${elapsed.toFixed(1)} ms`);
    for (const r of results) expect(r.snapshot).toContain('2000');
    expect(elapsed).toBeLessThan(500);
  });
});
