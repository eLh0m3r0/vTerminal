/**
 * Large sessions and hostile output: attach snapshots far beyond the frame limit, a program that
 * sets a giant title, and that serialising a big session never stalls the other sessions.
 * Also what the daemon makes of OSC 7 cwd reports (host, stale reports).
 */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { cpus, hostname, loadavg } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import type { DaemonClient } from '../../src/daemon/client';
import { createConnection } from 'node:net';
import {
  encodeJsonFrame,
  FrameDecoder,
  KIND_JSON,
  KIND_SNAPSHOT,
  MAX_FRAME_BYTES,
} from '../../src/shared/protocol/frames';
import { LIST_PAGE, PROTOCOL_VERSION } from '../../src/shared/protocol/messages';
import { homeLayout } from '../../src/shared/protocol/paths';
import {
  Recorder,
  Screen,
  createArgs,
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

/** A node script in the terminal: prints `output`, sets the title "done", then stays. */
function nodeProgram(output: string, cols = 240, rows = 50, scrollback = 20_000) {
  const script = `process.stdout.write(${output});process.stdout.write('\\x1b]0;done\\x07');setInterval(()=>{},1e9);`;
  return {
    ...createArgs(process.execPath, ['-e', script], { cols, rows }),
    scrollback,
  };
}

/** The same text as TRUECOLOUR prints. */
function truecolourText(rowsOfOutput: number): string {
  const lines: string[] = [];
  for (let i = 0; i < rowsOfOutput; i += 1) {
    let line = '';
    for (let c = 0; c < 240; c += 4) {
      line += `\x1b[38;2;${c};${i % 256};${(i * c) % 256}m${String(i % 10).repeat(4)}`;
    }
    lines.push(`${line}\x1b[0m\r\n`);
  }
  return lines.join('');
}

/** `rowsOfOutput` lines of 240 truecolour columns (a colour change every 4 cells). */
const TRUECOLOUR = (rowsOfOutput: number): string =>
  `(()=>{let o='';for(let i=0;i<${rowsOfOutput};i++){let l='';for(let c=0;c<240;c+=4)l+='\\x1b[38;2;'+c+';'+(i%256)+';'+((i*c)%256)+'m'+String(i%10).repeat(4);o+=l+'\\x1b[0m\\r\\n';}return o;})()`;

async function waitForTitle(
  d: TestDaemon,
  id: string,
  title: string,
  timeoutMs = 30_000,
): Promise<void> {
  await waitFor(async () => (await d.client.request('info', { id })).title === title, {
    timeoutMs,
    what: `title ${title}`,
  });
}

/**
 * Attaches over a raw socket that only counts the snapshot bytes: a DaemonClient would join and
 * decode them in this process, which would then stall the measurement itself.
 */
function rawAttach(socketPath: string, id: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath);
    const decoder = new FrameDecoder();
    let bytes = 0;
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.write(encodeJsonFrame({ t: 'hello', protocol: PROTOCOL_VERSION, client: 'raw' }));
      socket.write(encodeJsonFrame({ t: 'req', rid: 1, op: 'attach', args: { id } }));
    });
    socket.on('data', (chunk: Buffer) => {
      for (const frame of decoder.push(chunk)) {
        if (frame.kind === KIND_SNAPSHOT) bytes += frame.data.byteLength;
        if (frame.kind === KIND_JSON && (frame.message as { t?: string }).t === 'res') {
          socket.destroy();
          resolve(bytes);
        }
      }
    });
  });
}

/** Keystroke → PTY echo round trips on `id`, measured until `until` settles. */
async function echoLatencies(
  client: DaemonClient,
  recorder: Recorder,
  id: string,
  until: Promise<unknown>,
  tag = 'k',
): Promise<number[]> {
  const progress = { done: false };
  const finish = (): void => {
    progress.done = true;
  };
  until.then(finish, finish);
  const latencies: number[] = [];
  for (let i = 0; !progress.done || i < 5; i += 1) {
    const marker = `${tag}${i}z`;
    const started = performance.now();
    // A newline each time: a terminal line holds at most MAX_CANON (1024) bytes.
    client.write(id, `${marker}\n`);
    await waitFor(() => recorder.text(id).includes(marker), { intervalMs: 1, timeoutMs: 10_000 });
    latencies.push(performance.now() - started);
  }
  return latencies;
}

describe('large and hostile sessions', () => {
  it('attaches a 20 000-line truecolour session (snapshot far over the frame limit) exactly', async () => {
    const d = await daemon();
    const big = nodeProgram(TRUECOLOUR(20_000));
    await d.client.request('create', big);
    await waitForTitle(d, big.id, 'done');

    const viewer = await d.connect();
    const recorder = new Recorder(viewer);
    const attach = await viewer.request('attach', { id: big.id });
    expect(Buffer.byteLength(attach.snapshot)).toBeGreaterThan(MAX_FRAME_BYTES);
    const screen = new Screen(attach, 20_000);
    cleanups.push(() => {
      screen.dispose();
    });
    await screen.flush();
    const lines = screen.lines();
    expect(lines).toHaveLength(20_000);
    expect(lines[0]).toBe('0'.repeat(240));
    expect(lines[19_999]).toBe('9'.repeat(240));
    // The replayed colours are the session's: compare a cell deep in the scrollback.
    const cell = screen.term.buffer.active.getLine(12_345)?.getCell(100);
    expect(cell?.getFgColor()).toBe((100 << 16) | ((12_345 % 256) << 8) | ((12_345 * 100) % 256));
    // Live output follows the snapshot on the same connection.
    viewer.write(big.id, 'after');
    await recorder.waitForText(big.id, 'after');
  });

  it('serialising a big session for attach or disk never stalls the other sessions', async () => {
    const d = await daemon({ snapshotIntervalMs: 1000 });
    // The big session comes back from a snapshot (one replay of 26 MB): printed by a program
    // instead, the 1 s disk snapshots of its still-growing screen would compete with parsing it,
    // and on a busy machine setting up alone took minutes. Setting up is not what is measured.
    const { sessionsDir } = homeLayout(d.home);
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    const content = truecolourText(20_000);
    const big = {
      ...createArgs('/bin/cat', [], { cols: 240, rows: 50 }),
      scrollback: 20_000,
      restore: { banner: '-- restored --' },
    };
    const header = {
      version: 2,
      id: big.id,
      savedAt: 1,
      cwd: '/tmp',
      file: '/bin/cat',
      cols: 240,
      rows: 50,
      title: 'done',
      bytes: Buffer.byteLength(content),
    };
    const file = `${sessionsDir}/${big.id}.json`;
    writeFileSync(file, `${JSON.stringify(header)}\n${content}`);
    expect((await d.client.request('create', big, { timeoutMs: 300_000 })).restored).toBe(true);
    const echo = createArgs('/bin/cat', []);
    await d.client.request('create', echo);
    await d.recorder.attach(echo.id);
    // The same round trips with nothing else going on: what this machine manages right now.
    const idle = await echoLatencies(
      d.client,
      d.recorder,
      echo.id,
      new Promise((resolve) => setTimeout(resolve, 1500)),
      'b',
    );

    // Within the measured window: two attach snapshots and a disk snapshot of the big session
    // (made dirty again by the terminal echoing one character).
    const mtime = (): number => (existsSync(file) ? statSync(file).mtimeMs : 0);
    const before = mtime();
    const { socket } = homeLayout(d.home);
    d.client.write(big.id, 'x');
    const work = (async () => {
      expect(await rawAttach(socket, big.id)).toBeGreaterThan(MAX_FRAME_BYTES);
      expect(await rawAttach(socket, big.id)).toBeGreaterThan(MAX_FRAME_BYTES);
      await waitFor(() => mtime() > before, {
        timeoutMs: 60_000,
        what: 'a new disk snapshot',
      });
    })();
    const latencies = await echoLatencies(d.client, d.recorder, echo.id, work);
    await work;
    const quantile = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b);
      return (q: number): number =>
        sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))] ?? 0;
    };
    const at = quantile(latencies);
    const base = quantile(idle);
    // Runnable processes per core: above 1 the session service waits for a core between its
    // slices of work, however short they are (the OS's doing, not ours).
    const busy = Math.max(1, (loadavg()[0] ?? 0) / cpus().length);
    console.log(
      `echo during big snapshots: ${latencies.length} round trips, median ${at(0.5).toFixed(1)} ms, p95 ${at(0.95).toFixed(1)} ms, worst ${at(1).toFixed(1)} ms; idle p95 ${base(0.95).toFixed(1)} ms, worst ${base(1).toFixed(1)} ms; load per core ${busy.toFixed(1)}`,
    );
    expect(latencies.length).toBeGreaterThan(20);
    // Quiet machine: p95 under 10 ms and the worst 20-40 ms; serialising one 10 000-line
    // session alone used to block every session for 700+ ms. The bounds hold on a quiet
    // machine and grow with what the same machine shows without the snapshots and with its
    // load (busy with other work).
    expect(at(0.95)).toBeLessThan(Math.max(100 * busy, 4 * base(0.95)));
    expect(at(1)).toBeLessThan(Math.max(500 * busy, 4 * base(1) + 100));
  }, 300_000);

  it('a program setting an 8.5 MB title cannot break info, list or attach', async () => {
    const d = await daemon();
    const hostile = nodeProgram(
      `'\\x1b]0;'+'T'.repeat(8.5*1024*1024)+'\\x07'+'\\x1b]7;file://localhost/'+'x'.repeat(9*1024*1024)+'\\x07'+'\\x1b]9;'+'N'.repeat(8*1024*1024)+'\\x07after-title\\r\\n'`,
      80,
      24,
      100,
    );
    await d.client.request('create', hostile);
    await waitForTitle(d, hostile.id, 'done');
    const info = await d.client.request('info', { id: hostile.id });
    expect(info.cwd).not.toMatch(/^\/x/);
    expect((await d.client.request('list', {})).map((s) => s.id)).toEqual([hostile.id]);
    const attach = await d.client.request('attach', { id: hostile.id });
    expect(attach.snapshot).toContain('after-title');
    // The notification arrived as a short signal, the giant title never as an event.
    const notify = await d.recorder.waitForEvent(
      'signal',
      (e) => e.id === hostile.id && e.signal.kind === 'notify',
    );
    expect(JSON.stringify(notify).length).toBeLessThan(1000);
    const titles = d.recorder.events.flatMap((e) => (e.type === 'info' ? [e.info.title] : []));
    expect(Math.max(...titles.map((t) => t.length))).toBe(4096);
  });

  it('every request is answered, also when the session goes away during attach', async () => {
    const d = await daemon();
    const big = nodeProgram(TRUECOLOUR(20_000));
    await d.client.request('create', big);
    await waitForTitle(d, big.id, 'done');
    const viewer = await d.connect();
    const attaching = viewer.request('attach', { id: big.id });
    await d.client.request('kill', { id: big.id });
    await expect(attaching).rejects.toMatchObject({ name: 'DaemonRequestError' });
    expect(await viewer.request('list', {})).toEqual([]);
  });

  it('a disk snapshot of a big session restores after a "reboot"', async () => {
    const home = tempHome();
    const first = await startTestDaemon({ home });
    const big = nodeProgram(TRUECOLOUR(5000), 240, 50, 5000);
    const info = await first.client.request('create', big);
    await waitForTitle(first, big.id, 'done');
    process.kill(first.pid, 'SIGTERM');
    await waitForExit(first.pid);
    await waitForExit(info.pid ?? 0);
    first.client.close();
    const second = await daemon({ home });
    const restored = await second.client.request('create', {
      ...createArgs('/bin/cat', [], { cols: 240, rows: 50 }),
      id: big.id,
      scrollback: 5000,
      restore: { banner: '-- restored --' },
    });
    expect(restored.restored).toBe(true);
    const screen = new Screen(await second.client.request('attach', { id: big.id }), 5000);
    cleanups.push(() => {
      screen.dispose();
    });
    await screen.flush();
    const lines = screen.lines();
    expect(lines[0]).toBe('0'.repeat(240));
    expect(lines).toContain('-- restored --');
    expect(lines.indexOf('-- restored --')).toBeGreaterThan(lines.indexOf('9'.repeat(240)));
  });

  it('still restores snapshots in the previous (version 1) format', async () => {
    const d = await daemon();
    const { sessionsDir } = homeLayout(d.home);
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      `${sessionsDir}/legacy1.json`,
      JSON.stringify({
        version: 1,
        id: 'legacy1',
        savedAt: 1,
        cwd: '/tmp',
        file: '/bin/sh',
        cols: 80,
        rows: 24,
        title: 'old',
        serialized: 'from the old format\r\n',
      }),
    );
    const info = await d.client.request('create', {
      ...createArgs('/bin/cat', []),
      id: 'legacy1',
      restore: { banner: '-- restored --' },
    });
    expect(info.restored).toBe(true);
    expect((await d.client.request('attach', { id: 'legacy1' })).snapshot).toContain(
      'from the old format',
    );
  });
});

describe('restores and limits, round 2', () => {
  describe('ending a session while its restore is still running', () => {
    /** A snapshot that takes a while to replay. */
    function slowSnapshot(home: string, id: string): void {
      const { sessionsDir } = homeLayout(home);
      mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
      const serialized = `${'b'.repeat(238)}\r\n`.repeat(80_000);
      const header = {
        version: 2,
        id,
        savedAt: 1,
        cwd: '/tmp',
        file: '/bin/sh',
        cols: 240,
        rows: 50,
        title: '',
        bytes: Buffer.byteLength(serialized),
      };
      writeFileSync(`${sessionsDir}/${id}.json`, `${JSON.stringify(header)}\n${serialized}`);
    }
    const restoreArgs = (id: string) => ({
      ...createArgs('/bin/sh', [], { cols: 240, rows: 50 }),
      id,
      scrollback: 1000,
      restore: { banner: '-- restored --' },
    });

    it('kill wins: no session comes to life afterwards, its snapshot is gone', async () => {
      const d = await daemon();
      slowSnapshot(d.home, 'slow1');
      const create = d.client.request('create', restoreArgs('slow1'), { timeoutMs: 60_000 });
      create.catch(() => undefined);
      const killed = d.client.request('kill', { id: 'slow1' }, { timeoutMs: 60_000 });
      await expect(killed).resolves.toBeNull();
      await expect(create).rejects.toThrow(/ended while it was being created/);
      expect(await d.client.request('list', {})).toEqual([]);
      expect(existsSync(`${homeLayout(d.home).sessionsDir}/slow1.json`)).toBe(false);
      await expect(d.client.request('info', { id: 'slow1' })).rejects.toThrow(
        /not-found|no session/i,
      );
    });

    it('Restart (kill, then create) during a restore ends in one fresh session', async () => {
      const d = await daemon();
      slowSnapshot(d.home, 'slow2');
      const create = d.client.request('create', restoreArgs('slow2'), { timeoutMs: 60_000 });
      create.catch(() => undefined);
      await d.client.request('kill', { id: 'slow2' }, { timeoutMs: 60_000 });
      const fresh = await d.client.request('create', {
        ...createArgs('/bin/sh', []),
        id: 'slow2',
      });
      expect(fresh.restored).toBe(false);
      await expect(create).rejects.toThrow();
      const list = await d.client.request('list', {});
      expect(list.map((s) => [s.id, s.pid])).toEqual([['slow2', fresh.pid]]);
    });

    it('set-aside snapshots and temporary files of crashed writes do not pile up', async () => {
      const home = tempHome();
      const { sessionsDir } = homeLayout(home);
      mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
      // Left by an earlier daemon: a temp file of a write it never finished, and a set-aside one.
      writeFileSync(`${sessionsDir}/old1.json.99999.0badc0de.tmp`, 'half a snapshot');
      writeFileSync(`${sessionsDir}/old2.json.bad`, 'garbage');
      writeFileSync(`${sessionsDir}/keep.txt`, 'not ours');
      const d = await daemon({ home });
      await waitFor(() => !existsSync(`${sessionsDir}/old1.json.99999.0badc0de.tmp`), {
        what: 'the crashed write swept at start',
      });
      // End All (shutdown with endSessions) takes every snapshot, set aside or not.
      await d.client.request('shutdown', { endSessions: true });
      await waitForExit(d.pid);
      expect(readdirSync(sessionsDir)).toEqual(['keep.txt']);
    });

    it('shutdown with endSessions during a restore leaves no process and no snapshot', async () => {
      const d = await daemon();
      slowSnapshot(d.home, 'slow3');
      const create = d.client.request('create', restoreArgs('slow3'), { timeoutMs: 60_000 });
      create.catch(() => undefined);
      await d.client.request('shutdown', { endSessions: true });
      await waitForExit(d.pid);
      expect(existsSync(`${homeLayout(d.home).sessionsDir}/slow3.json`)).toBe(false);
    });
  });

  it('restores a snapshot of more than 50 M characters (xterm.js would drop it in one write)', async () => {
    const d = await daemon();
    const { sessionsDir } = homeLayout(d.home);
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    const serialized = `${'a'.repeat(238)}\r\n`.repeat(220_000) + 'last line of the old session';
    expect(serialized.length).toBeGreaterThan(50_000_000);
    const header = {
      version: 2,
      id: 'huge1',
      savedAt: 1,
      cwd: '/tmp',
      file: '/bin/sh',
      cols: 240,
      rows: 50,
      title: '',
      bytes: Buffer.byteLength(serialized),
    };
    writeFileSync(`${sessionsDir}/huge1.json`, `${JSON.stringify(header)}\n${serialized}`);
    const args = {
      ...createArgs('/bin/cat', [], { cols: 240, rows: 50 }),
      id: 'huge1',
      scrollback: 1000,
      restore: { banner: '-- restored --' },
    };
    // A second create of the same session while the first still restores waits for it and is
    // then told the session exists (no second session, no second restore).
    const [first, second] = await Promise.allSettled([
      d.client.request('create', args, { timeoutMs: 60_000 }),
      d.client.request('create', args, { timeoutMs: 60_000 }),
    ]);
    expect(first.status === 'fulfilled' && first.value.restored).toBe(true);
    expect(second.status === 'rejected' && String(second.reason)).toMatch(/already exists/);
    expect(await d.client.request('list', {})).toHaveLength(1);
    const attach = await d.client.request('attach', { id: 'huge1' }, { timeoutMs: 60_000 });
    expect(attach.snapshot).toContain('last line of the old session');
    expect(attach.snapshot).toContain('-- restored --');
  }, 120_000);

  it("a re-attach brings back the program's colours and title stack; a restore resets them", async () => {
    const d = await daemon();
    const program = createArgs('/bin/sh', [
      '-c',
      "printf '\\033]4;1;rgb:ff/00/00\\033\\\\\\033]11;#102030\\007\\033]4;9;?\\007" +
        "\\033]2;shell\\007\\033[22;2t\\033]2;editor\\007\\033[20h ready'; exec sleep 60",
    ]);
    await d.client.request('create', program);
    await waitFor(
      async () => (await d.client.request('info', { id: program.id })).title === 'editor',
    );
    const { snapshot } = await d.client.request('attach', { id: program.id });
    // Colours as the program set them (the query changed nothing), LNM, the pushed title.
    expect(snapshot).toContain('\x1b]4;1;rgb:ff/00/00\x1b\\');
    expect(snapshot).toContain('\x1b]11;#102030\x1b\\');
    expect(snapshot).not.toContain('\x1b]4;9;');
    expect(snapshot).toContain('\x1b[20h');
    expect(snapshot).toContain('\x1b]2;shell\x07\x1b[22;2t\x1b]2;editor\x07');
    // A program that pushed the title (CSI 22 t) and pops it (CSI 23 t): the old one is back.
    const popper = createArgs('/bin/sh', [
      '-c',
      "printf '\\033]2;shell\\007\\033[22;2t\\033]2;vim\\007\\033[23;2t'; exec sleep 60",
    ]);
    await d.client.request('create', popper);
    await waitFor(
      async () => (await d.client.request('info', { id: popper.id })).title === 'shell',
    );
  });

  it('a session restored into a new shell has every mode a full-screen program left reset', async () => {
    const home = tempHome();
    const first = await startTestDaemon({ home });
    const tui = createArgs('/bin/sh', [
      '-c',
      "printf 'before\\n\\033[?1049h\\033[?1004h\\033[4h\\033[?7l\\033[?6h\\033[?45h\\033[?9h" +
        '\\033[?1006h\\033[?25l\\033[5 q\\033[3;10r\\033(0\\033[?2004h\\033[?1h\\033=' +
        '\\033]4;1;rgb:ff/00/00\\007\\033]11;#102030\\007\\033[20h' +
        "\\033]8;;https://x.test\\033\\\\inside the TUI'; exec sleep 60",
    ]);
    const info = await first.client.request('create', tui);
    await waitFor(
      async () => (await first.client.request('info', { id: tui.id })).foreground === 'sleep',
    );
    process.kill(first.pid, 'SIGTERM');
    await waitForExit(first.pid);
    await waitForExit(info.pid ?? 0);
    first.client.close();
    const second = await daemon({ home });
    await second.client.request('create', {
      ...createArgs('/bin/cat', []),
      id: tui.id,
      restore: { banner: '-- restored --' },
    });
    const attach = await second.client.request('attach', { id: tui.id });
    // The old program's colours went with it.
    expect(attach.snapshot).not.toContain('\x1b]4;1;');
    expect(attach.snapshot).not.toContain('\x1b]11;#');
    const screen = new Screen(attach);
    cleanups.push(() => {
      screen.dispose();
    });
    await screen.write('qq after');
    expect(screen.term.options.convertEol).toBe(false);
    const term = screen.term;
    expect(term.buffer.active.type).toBe('normal');
    expect(term.modes).toEqual({
      applicationCursorKeysMode: false,
      applicationKeypadMode: false,
      bracketedPasteMode: false,
      insertMode: false,
      mouseTrackingMode: 'none',
      originMode: false,
      reverseWraparoundMode: false,
      sendFocusMode: false,
      synchronizedOutputMode: false,
      wraparoundMode: true,
    });
    const core = (
      term as unknown as {
        _core: {
          _inputHandler: {
            _coreService: { isCursorHidden: boolean; decPrivateModes: { cursorStyle?: string } };
            _coreMouseService: { activeEncoding: string };
            _bufferService: { buffer: { scrollTop: number; scrollBottom: number } };
          };
        };
      }
    )._core._inputHandler;
    expect(core._coreService.isCursorHidden).toBe(false);
    expect(core._coreService.decPrivateModes.cursorStyle).toBeUndefined();
    expect(core._coreMouseService.activeEncoding).toBe('DEFAULT');
    expect([core._bufferService.buffer.scrollTop, core._bufferService.buffer.scrollBottom]).toEqual(
      [0, term.rows - 1],
    );
    // ASCII again (not DEC graphics), and the old screen above the banner.
    expect(screen.lines().some((line) => line.endsWith('qq after'))).toBe(true);
    expect(screen.lines()).toContain('-- restored --');
  });

  it('a snapshot that cannot be replayed is moved aside and the session starts fresh', async () => {
    const d = await daemon();
    const { sessionsDir } = homeLayout(d.home);
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    writeFileSync(`${sessionsDir}/bad1.json`, '{"version":2,"id":"bad1"}\ngarbage');
    const args = { ...createArgs('/bin/cat', []), id: 'bad1', restore: { banner: 'x' } };
    expect((await d.client.request('create', args)).restored).toBe(false);
    expect(readdirSync(sessionsDir).sort()).toEqual(['bad1.json.bad']);
    await d.client.request('kill', { id: 'bad1' });
    // Not tried again.
    expect((await d.client.request('create', args)).restored).toBe(false);
  });

  it('lists in pages and refuses sessions beyond the limit', async () => {
    const d = await daemon({ maxSessions: 105 });
    for (let i = 0; i < 105; i += 1) {
      await d.client.request('create', {
        ...createArgs('/usr/bin/true', []),
        id: `p${String(i).padStart(3, '0')}`,
      });
    }
    await expect(
      d.client.request('create', { ...createArgs('/usr/bin/true', []), id: 'p999' }),
    ).rejects.toMatchObject({ code: 'limit' });
    const first = await d.client.request('list', {});
    expect(first).toHaveLength(LIST_PAGE);
    expect(first[0]?.id).toBe('p000');
    expect((await d.client.request('list', { after: 'p099' })).map((s) => s.id)).toEqual([
      'p100',
      'p101',
      'p102',
      'p103',
      'p104',
    ]);
    expect(await d.client.listAll()).toHaveLength(105);
  });

  it('a snapshot write that failed is tried again later, not marked as done', async () => {
    const d = await daemon({ snapshotIntervalMs: 200 });
    const { sessionsDir, daemonLog } = homeLayout(d.home);
    mkdirSync(sessionsDir, { recursive: true, mode: 0o700 });
    chmodSync(sessionsDir, 0o500);
    cleanups.push(() => {
      chmodSync(sessionsDir, 0o700);
    });
    const args = createArgs('/bin/sh', []);
    await d.client.request('create', args);
    await d.recorder.attach(args.id);
    d.client.write(args.id, 'echo retry-$((4+4))\n');
    await d.recorder.waitForText(args.id, 'retry-8');
    await waitFor(() => readFileSync(daemonLog, 'utf8').includes('snapshot write failed'));
    chmodSync(sessionsDir, 0o700);
    // No new output: the session is still dirty because its last snapshot never landed.
    await waitFor(
      () => readFileSync(`${sessionsDir}/${args.id}.json`, 'utf8').includes('retry-8'),
      {
        timeoutMs: 5000,
      },
    );
  });
});

describe('cwd reports (OSC 7)', () => {
  const osc7 = (host: string, path: string): string =>
    `printf '\\033]7;file://${host}${path}\\007'\n`;

  it('ignores reports from other machines and honours this one', async () => {
    const d = await daemon();
    const args = createArgs('/bin/sh', []);
    await d.client.request('create', args);
    await d.recorder.attach(args.id);
    d.client.write(args.id, osc7(hostname(), '/usr/bin'));
    await waitFor(async () => (await d.client.request('info', { id: args.id })).cwd === '/usr/bin');
    // A shell inside ssh reports its remote cwd; the local one is still /usr/bin.
    d.client.write(
      args.id,
      `${osc7('build-server.example.com', '/srv/remote')}echo sent-$((1+1))\n`,
    );
    await d.recorder.waitForText(args.id, 'sent-2');
    expect((await d.client.request('info', { id: args.id })).cwd).toBe('/usr/bin');
  });

  it('a report stops counting once another program replaced the reporting shell', async () => {
    const d = await daemon();
    const dir = realpathSync(mkdtempSync('/tmp/vtd-cwd-'));
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    // The shell reports /usr, moves elsewhere without reporting, and is replaced by cat.
    const args = createArgs('/bin/sh', [
      '-c',
      `printf '\\033]7;file://localhost/usr\\007'; cd ${dir}; read go; exec /bin/cat`,
    ]);
    await d.client.request('create', args);
    await waitFor(async () => (await d.client.request('info', { id: args.id })).cwd === '/usr');
    d.client.write(args.id, 'go\n');
    await waitFor(async () => (await d.client.request('info', { id: args.id })).cwd === dir, {
      what: 'cwd from the process once cat replaced the shell',
    });
  });

  it('a restored session follows the new shell when it sends no reports (integration off)', async () => {
    const home = tempHome();
    const first = await startTestDaemon({ home });
    const args = createArgs('/bin/sh', [], { cwd: '/usr' });
    const info = await first.client.request('create', args);
    first.client.write(args.id, `${osc7('localhost', '/usr')}`);
    await waitFor(async () => (await first.client.request('info', { id: args.id })).cwd === '/usr');
    process.kill(first.pid, 'SIGTERM');
    await waitForExit(first.pid);
    await waitForExit(info.pid ?? 0);
    first.client.close();

    const second = await daemon({ home });
    await second.client.request('create', { ...args, restore: { banner: 'restored' } });
    await second.recorder.attach(args.id);
    second.client.write(args.id, 'cd /bin\n');
    await waitFor(
      async () => (await second.client.request('info', { id: args.id })).cwd === '/bin',
      {
        what: 'cwd of the restored shell after cd',
      },
    );
  });
});
