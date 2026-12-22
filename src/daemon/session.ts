/**
 * One PTY session owned by the daemon.
 *
 * Every byte the PTY produces is fed into a headless xterm (the authoritative screen state used
 * for attach snapshots and disk snapshots) and forwarded to attached clients. Output is flow
 * controlled: the PTY is paused while the headless parser or any attached client lags behind.
 *
 * Snapshots are serialised in time slices (./serialize.ts) so that a big session never stalls
 * the others; while one is taken, parser input is held back (the buffer must not change under
 * the serialiser) and flow control pauses the PTY if that takes long. Snapshots of a session are
 * taken one at a time.
 */
import { hostname } from 'node:os';
import { Terminal } from '@xterm/headless';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { spawn as spawnPty, type IPty } from 'node-pty';
import { MAX_DATA_CHUNK } from '@shared/protocol/frames';
import {
  FLOW_HIGH_WATERMARK,
  FLOW_LOW_WATERMARK,
  type CreateArgs,
  type DaemonEvent,
  type SessionInfo,
  type SessionSignal,
} from '@shared/protocol/messages';
import { describeError, type Logger } from './log';
import type { NativeApi } from './native';
import {
  PROGRAM_STATUS_OSC,
  PROGRAM_STATUS_REPLY,
  isProgramStatusProbe,
  parseOsc777,
  parseOsc9,
  parseOsc99,
  parseProgramStatus,
  type TerminalSignal,
} from '@shared/agents/signals';
import { isLocalHostname, parseOsc133, parseOsc7 } from '@shared/terminal/osc';
import { PROGRAM_COLOR_OSCS, ProgramColors } from './programColors';
import { replayInto } from '@shared/terminal/replay';
import { serializeIncrementally } from './serialize';
import type { Snapshot, SnapshotData } from './snapshots';

/** Pause the PTY when this many bytes wait for the headless parser; resume below the low mark. */
export const HEADLESS_HIGH_WATERMARK = 4 * 1024 * 1024;
export const HEADLESS_LOW_WATERMARK = 1024 * 1024;
/** Re-check delays after OSC 133;C (command started). */
const FOLLOW_UP_DELAYS_MS = [60, 400];
/** Minimum interval between output-triggered info refreshes / activity events. */
const OUTPUT_THROTTLE_MS = 1000;
/** Notification sequences closer together than this are dropped (a flood must not flood events). */
const NOTIFY_THROTTLE_MS = 250;
/** Title changes are reported at most this often (agents animate a spinner in the title). */
const TITLE_THROTTLE_MS = 250;
const KILL_GRACE_MS = 2000;
/** Longest stretch a snapshot serialises before letting other sessions run. */
const SERIALIZE_SLICE_MS = 4;
/**
 * Caps on what a program can make the daemon store and send (titles and paths are shown in tabs
 * and travel in every info message). Longer titles are cut, longer cwd reports ignored.
 */
export const MAX_TITLE_CHARS = 4096;
export const MAX_CWD_CHARS = 4096;
/** OSC 7 payloads longer than this cannot hold a usable path (3 characters per encoded byte). */
const MAX_OSC7_PAYLOAD = 3 * MAX_CWD_CHARS + 512;
/** Notification payloads are cut to this before parsing (the texts shown are far shorter). */
const MAX_NOTIFY_PAYLOAD = 16 * 1024;

/**
 * Written after a restored snapshot so the new shell starts in a sane terminal state even if the
 * snapshot was taken inside a full-screen program (nvim, tmux, less): a soft reset (DECSTR: SGR,
 * scroll region, origin, insert and wrap modes, cursor shown, cursor and keypad keys, bracketed
 * paste, focus reporting, reverse wrap, charsets, saved cursor) plus what it leaves alone: every
 * mouse mode and encoding, the cursor style and an open hyperlink. Leaving the alternate screen
 * is done separately and only when needed, because `CSI ?1049l` also restores the saved cursor.
 */
export const RESTORE_RESET =
  '\x1b[!p\x1b[?9l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1005l\x1b[?1006l\x1b[?1015l\x1b[?1016l' +
  '\x1b[0 q\x1b]8;;\x1b\\\x1b[20l' +
  // The old program's colours go with it.
  '\x1b]104\x1b\\\x1b]110\x1b\\\x1b]111\x1b\\\x1b]112\x1b\\';
const LEAVE_ALT_SCREEN = '\x1b[?1049l';

/** Where an attached client's output goes; implemented by the server's connection. */
export interface AttachmentSink {
  readonly connectionId: number;
  sendData(sessionId: string, chunk: Uint8Array): void;
  /** Bytes buffered in the socket and not yet flushed to the peer. */
  writableLength(): number;
}

/** A captured screen: serialised parts (joined, the snapshot) and the size they belong to. */
export interface Capture {
  readonly cols: number;
  readonly rows: number;
  readonly parts: readonly string[];
  /** Buffer rows the snapshot covers (scrollback included). */
  readonly lines: number;
}

const performanceNow = (): number => performance.now();

/** Restoring from a snapshot failed; the caller starts the session without it. */
export class RestoreError extends Error {
  override name = 'RestoreError';
}

interface HeldWrite {
  readonly data: string | Uint8Array;
  readonly callback: (() => void) | undefined;
}

/** Cuts `text` to `max` UTF-16 units without splitting a surrogate pair. */
function clip(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(max - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

interface Attachment {
  readonly sink: AttachmentSink;
  state: 'attaching' | 'live';
  /** Output that arrived while the snapshot was being taken. */
  buffered: Buffer[];
  /** Bytes queued or sent to this client and not yet acknowledged. */
  unacked: number;
}

export interface SessionDeps {
  readonly native: NativeApi;
  readonly logger: Logger;
  /** Wall-clock time (start times, snapshot dates). */
  readonly now: () => number;
  /**
   * Monotonic time for the throttles (activity, info refresh, notifications): a clock set back
   * must not silence a session for that long.
   */
  readonly monotonic?: () => number;
  readonly emit: (event: DaemonEvent) => void;
  /** Called when new output makes the on-disk snapshot stale. */
  readonly onDirty: (session: Session) => void;
  /** Called when the session's process exits. */
  readonly onExit: (session: Session) => void;
}

export class SessionError extends Error {
  constructor(
    readonly code: 'spawn-failed' | 'not-running',
    message: string,
  ) {
    super(message);
  }
}

export class Session {
  readonly id: string;
  readonly file: string;
  readonly createdAt: number;
  readonly restored: boolean;
  private readonly term: Terminal;
  private pty: IPty | null = null;
  private cols: number;
  private rows: number;
  private oscCwd: string | null = null;
  /** Foreground process that reported `oscCwd`; the report is only trusted while it is in front. */
  private oscCwdOwner: string | null = null;
  /** Host names that count as this machine in OSC 7 reports. */
  private readonly localHostnames: string[];
  /** Parser input held back while a snapshot is being serialised; null when not capturing. */
  private held: HeldWrite[] | null = null;
  /** Snapshots of this session are taken one after another. */
  private captures: Promise<unknown> = Promise.resolve();
  private title = '';
  private foreground: string | null = null;
  private lastCommandExit: number | null = null;
  private exitCode: number | null = null;
  private exitSignal: number | null = null;
  private exited = false;
  private disposed = false;
  private paused = false;
  private headlessPending = 0;
  private lastRefreshAt = Number.NEGATIVE_INFINITY;
  private lastActivityAt = Number.NEGATIVE_INFINITY;
  private lastNotifyAt = Number.NEGATIVE_INFINITY;
  /** Colours the program set (OSC 4/10/11/12), which snapshots carry. */
  private readonly colors = new ProgramColors();
  private lastInfoKey = '';
  private readonly attachments = new Map<number, Attachment>();
  /** Detaches per connection, so an attach queued before a detach is not completed after it. */
  private readonly detaches = new Map<number, number>();
  private readonly exitWaiters: (() => void)[] = [];
  private readonly pendingParsed = new Set<() => void>();
  dirty = false;
  /** Monotonic times of the last output and of the last snapshot (null: none yet). */
  private lastOutputAt = Number.NEGATIVE_INFINITY;
  private lastSnapshotAt: number | null = null;

  private constructor(
    args: CreateArgs,
    private readonly deps: SessionDeps,
    restored: boolean,
    initialSize: { cols: number; rows: number },
  ) {
    this.id = args.id;
    this.file = args.spec.file;
    this.cols = args.spec.cols;
    this.rows = args.spec.rows;
    this.createdAt = deps.now();
    this.restored = restored;
    this.localHostnames = [hostname()];
    this.term = new Terminal({
      cols: initialSize.cols,
      rows: initialSize.rows,
      scrollback: args.scrollback,
      allowProposedApi: true,
      // The title stack (CSI 22/23 t): a full-screen program's title goes when it ends.
      windowOptions: { pushTitle: true, popTitle: true },
    });
    this.term.loadAddon(new Unicode11Addon());
    this.term.unicode.activeVersion = '11';
    this.registerHandlers();
  }

  /** Creates the session, replays a restore snapshot if given, then starts the process. */
  static async create(
    args: CreateArgs,
    deps: SessionDeps,
    restore: Snapshot | null,
  ): Promise<Session> {
    const initial = restore ? { cols: restore.cols, rows: restore.rows } : args.spec;
    const session = new Session(args, deps, restore !== null, {
      cols: initial.cols,
      rows: initial.rows,
    });
    if (restore) {
      try {
        await session.replay(restore, args);
      } catch (error) {
        session.dispose();
        throw new RestoreError(`replaying the snapshot failed: ${describeError(error)}`);
      }
    }
    try {
      session.start(args);
    } catch (error) {
      session.term.dispose();
      session.disposed = true;
      throw new SessionError(
        'spawn-failed',
        `cannot start ${args.spec.file}: ${describeError(error)}`,
      );
    }
    return session;
  }

  /**
   * Replays a snapshot piece by piece, each after the previous one was parsed (a snapshot can be
   * far larger than what xterm.js accepts pending at once), then resets every mode a full-screen
   * program may have left and writes the banner.
   */
  private async replay(restore: Snapshot, args: CreateArgs): Promise<void> {
    if (!(await replayInto(this.term, restore.serialized, () => !this.disposed))) {
      throw new Error('the session was removed');
    }
    const banner = args.restore?.banner ?? '';
    const inAltScreen = await this.afterParsed(() => this.term.buffer.active.type === 'alternate');
    const leave = inAltScreen ? LEAVE_ALT_SCREEN : '';
    this.term.write(`${leave}${RESTORE_RESET}\r\n\x1b[2m${banner}\x1b[0m\r\n`);
    await this.afterParsed(() => {
      if (restore.cols !== args.spec.cols || restore.rows !== args.spec.rows) {
        this.term.resize(args.spec.cols, args.spec.rows);
      }
    });
    // The snapshot's cwd is where the new shell starts (the caller passes it as spec.cwd); it is
    // not a report of the new process, which may never send one (integration off).
  }

  private start(args: CreateArgs): void {
    const { spec } = args;
    // node-pty always sets PWD=cwd and TERM (env.TERM, else "xterm"); nothing else is added.
    const pty = spawnPty(spec.file, spec.args, {
      name: spec.env.TERM ?? 'xterm',
      cols: spec.cols,
      rows: spec.rows,
      cwd: spec.cwd,
      env: spec.env,
      encoding: null,
    });
    this.pty = pty;
    // With `encoding: null` node-pty delivers Buffers although its typings say string.
    pty.onData((chunk: string | Buffer) => {
      this.onOutput(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    });
    pty.onExit(({ exitCode, signal }) => {
      void this.onProcessExit(exitCode, signal ?? 0);
    });
  }

  private registerHandlers(): void {
    this.term.parser.registerOscHandler(7, (data) => {
      const report = data.length <= MAX_OSC7_PAYLOAD ? parseOsc7(data) : null;
      // A report from another machine (a shell inside ssh) says nothing about the local cwd.
      if (
        report !== null &&
        report.path.length <= MAX_CWD_CHARS &&
        isLocalHostname(report.host, this.hostnames())
      ) {
        this.oscCwd = report.path;
        this.oscCwdOwner = this.currentForeground();
        this.refreshInfo();
      }
      return true;
    });
    this.term.parser.registerOscHandler(133, (data) => {
      const mark = parseOsc133(data);
      if (mark?.kind === 'command-finished') {
        this.lastCommandExit = mark.exitCode;
        this.emitSignal({ kind: 'command-finished', exitCode: mark.exitCode });
      }
      if (mark?.kind === 'command-executed') this.emitSignal({ kind: 'command-executed' });
      if (mark?.kind === 'command-finished' || mark?.kind === 'command-executed')
        this.refreshInfo();
      // The shell reports "executed" before the child has exec'd; a silent program (sleep, a
      // waiting agent) would otherwise never be seen as the foreground process.
      if (mark?.kind === 'command-executed') this.scheduleFollowUpRefresh();
      return false;
    });
    this.term.onTitleChange((title) => {
      this.title = clip(title, MAX_TITLE_CHARS);
      this.titleChanged();
    });
    this.term.onBell(() => {
      this.deps.emit({ type: 'bell', id: this.id });
    });
    // Program Status Protocol: answer the probe ourselves (attached or not — xterm.js does not
    // know this OSC, so there is never a second answer) and forward status reports.
    this.term.parser.registerOscHandler(PROGRAM_STATUS_OSC, (data) => {
      if (isProgramStatusProbe(data)) this.reply(PROGRAM_STATUS_REPLY);
      else this.emitSignal(parseProgramStatus(data));
      return true;
    });
    // Program-set colours: tracked for snapshots, then left to xterm.js (false: not consumed).
    for (const osc of PROGRAM_COLOR_OSCS) {
      this.term.parser.registerOscHandler(osc, (data) => {
        this.colors.handle(osc, data);
        return false;
      });
    }
    this.term.parser.registerOscHandler(9, (data) => {
      this.emitSignal(parseOsc9(clip(data, MAX_NOTIFY_PAYLOAD)));
      return false;
    });
    this.term.parser.registerOscHandler(777, (data) => {
      this.emitSignal(parseOsc777(clip(data, MAX_NOTIFY_PAYLOAD)));
      return false;
    });
    this.term.parser.registerOscHandler(99, (data) => {
      this.emitSignal(parseOsc99(clip(data, MAX_NOTIFY_PAYLOAD)));
      return false;
    });
    // Replies to terminal queries (device attributes, cursor position, colour queries, …). An
    // attached client's xterm.js answers them itself; with nobody attached the headless terminal
    // answers, so programs that wait for a reply (fish, vim, many TUIs) never stall in a
    // background session that no window shows.
    this.term.onData((reply) => {
      this.answerQuery(Buffer.from(reply, 'utf8'));
    });
    this.term.onBinary((reply) => {
      this.answerQuery(Buffer.from(reply, 'latin1'));
    });
  }

  /** This machine's names: the one at session start and the current one (it can change). */
  private hostnames(): readonly string[] {
    const now = hostname();
    return this.localHostnames.includes(now) ? this.localHostnames : [...this.localHostnames, now];
  }

  private currentForeground(): string | null {
    if (!this.running || !this.pty) return null;
    try {
      return this.pty.process;
    } catch {
      return null;
    }
  }

  /**
   * Writes to the headless terminal, in stream order. While a snapshot is being serialised the
   * write is held back and done right after it.
   */
  private feed(data: string | Uint8Array, callback?: () => void): void {
    if (this.held) this.held.push({ data, callback });
    else this.term.write(data, callback);
  }

  private release(): void {
    const held = this.held;
    this.held = null;
    if (!held || this.disposed) return;
    for (const write of held) this.term.write(write.data, write.callback);
  }

  /** The throttles' clock: monotonic (performance.now unless the deps give one). */
  private clock(): number {
    return (this.deps.monotonic ?? performanceNow)();
  }

  private emitSignal(signal: TerminalSignal | null): void {
    if (!signal) return;
    if (signal.kind === 'notify') {
      const now = this.clock();
      if (now - this.lastNotifyAt < NOTIFY_THROTTLE_MS) return;
      this.lastNotifyAt = now;
    }
    this.deps.emit({ type: 'signal', id: this.id, signal });
  }

  private reply(text: string): void {
    if (!this.running) return;
    try {
      this.pty?.write(text);
    } catch (error) {
      this.deps.logger.warn(`session ${this.id}: replying to a probe failed: ${String(error)}`);
    }
  }

  private answerQuery(reply: Buffer): void {
    if (this.attachments.size > 0 || !this.running) return;
    try {
      this.pty?.write(reply);
    } catch (error) {
      this.deps.logger.warn(
        `session ${this.id}: answering a terminal query failed: ${String(error)}`,
      );
    }
  }

  /**
   * Runs `fn` inside the headless write callback, i.e. after every byte written so far has been
   * parsed and before any later byte is. This must be synchronous with the callback: xterm keeps
   * parsing queued chunks in the same task right after invoking it.
   */
  private afterParsed<T>(fn: () => T): Promise<T> {
    if (this.disposed) return Promise.reject(new Error(`session ${this.id} was removed`));
    return new Promise<T>((resolve, reject) => {
      const cancel = (): void => {
        reject(new Error(`session ${this.id} was removed`));
      };
      this.pendingParsed.add(cancel);
      this.feed('', () => {
        if (!this.pendingParsed.delete(cancel)) return;
        try {
          resolve(fn());
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    });
  }

  get pid(): number | null {
    return this.pty?.pid ?? null;
  }

  get running(): boolean {
    return this.pty !== null && !this.exited;
  }

  get isPaused(): boolean {
    return this.paused;
  }

  private onOutput(chunk: Buffer): void {
    if (this.disposed) return;
    const length = chunk.byteLength;
    this.headlessPending += length;
    this.feed(chunk, () => {
      this.headlessPending -= length;
      this.updateFlow();
    });
    for (const attachment of this.attachments.values()) {
      attachment.unacked += length;
      if (attachment.state === 'attaching') attachment.buffered.push(chunk);
      else this.send(attachment, chunk);
    }
    if (!this.dirty) {
      this.dirty = true;
      this.deps.onDirty(this);
    }
    const now = this.clock();
    this.lastOutputAt = now;
    if (now - this.lastActivityAt >= OUTPUT_THROTTLE_MS) {
      this.lastActivityAt = now;
      this.deps.emit({ type: 'activity', id: this.id });
    }
    if (now - this.lastRefreshAt >= OUTPUT_THROTTLE_MS) this.refreshInfo();
    else this.scheduleTrailingRefresh();
    this.updateFlow();
  }

  private send(attachment: Attachment, chunk: Buffer): void {
    for (let offset = 0; offset < chunk.byteLength; offset += MAX_DATA_CHUNK) {
      attachment.sink.sendData(this.id, chunk.subarray(offset, offset + MAX_DATA_CHUNK));
    }
  }

  private backlog(attachment: Attachment): number {
    return Math.max(attachment.unacked, attachment.sink.writableLength());
  }

  /** Pauses or resumes the PTY according to parser and client backlogs (with hysteresis). */
  updateFlow(): void {
    const pty = this.pty;
    if (!pty || this.exited) return;
    const backlogs = [...this.attachments.values()].map((a) => this.backlog(a));
    const maxBacklog = backlogs.length > 0 ? Math.max(...backlogs) : 0;
    if (!this.paused) {
      if (this.headlessPending > HEADLESS_HIGH_WATERMARK || maxBacklog > FLOW_HIGH_WATERMARK) {
        this.paused = true;
        pty.pause();
      }
    } else if (this.headlessPending <= HEADLESS_LOW_WATERMARK && maxBacklog <= FLOW_LOW_WATERMARK) {
      this.paused = false;
      pty.resume();
    }
  }

  private async onProcessExit(exitCode: number, signal: number): Promise<void> {
    try {
      await this.afterParsed(() => undefined);
    } catch {
      // Disposed while exiting: still record the exit for waiters below.
    }
    this.exited = true;
    this.exitCode = signal ? null : exitCode;
    this.exitSignal = signal || null;
    this.foreground = null;
    this.dirty = true;
    this.deps.emit({
      type: 'exit',
      id: this.id,
      exitCode: this.exitCode,
      exitSignal: this.exitSignal,
    });
    this.refreshInfo();
    for (const resolve of this.exitWaiters.splice(0)) resolve();
    if (!this.disposed) this.deps.onExit(this);
  }

  private followUpTimers: NodeJS.Timeout[] = [];
  private trailingTimer: NodeJS.Timeout | null = null;
  private titleTimer: NodeJS.Timeout | null = null;
  private lastTitleAt = Number.NEGATIVE_INFINITY;

  /** The first change is reported at once, those right after it together, the last one always. */
  private titleChanged(): void {
    if (this.titleTimer !== null) return;
    const wait = TITLE_THROTTLE_MS - (this.clock() - this.lastTitleAt);
    if (wait <= 0) {
      this.lastTitleAt = this.clock();
      this.refreshInfo();
      return;
    }
    this.titleTimer = setTimeout(() => {
      this.titleTimer = null;
      this.lastTitleAt = this.clock();
      this.refreshInfo();
    }, wait);
  }

  /**
   * Output inside the throttle window still gets one refresh at its end (QA Q4): a shell's
   * first prompt usually arrives just after the refresh made while it was still exec'ing
   * (foreground "spawn-helper", cwd "/"), and nothing else would ever correct that.
   */
  private scheduleTrailingRefresh(): void {
    if (this.trailingTimer !== null) return;
    const wait = Math.max(0, OUTPUT_THROTTLE_MS - (this.clock() - this.lastRefreshAt));
    this.trailingTimer = setTimeout(() => {
      this.trailingTimer = null;
      this.refreshInfo();
    }, wait);
  }

  /** One-shot re-checks shortly after a command starts (no timers while idle). */
  private scheduleFollowUpRefresh(): void {
    for (const timer of this.followUpTimers) clearTimeout(timer);
    this.followUpTimers = FOLLOW_UP_DELAYS_MS.map((delay) =>
      setTimeout(() => {
        this.refreshInfo();
      }, delay),
    );
  }

  /** Recomputes the info and emits an `info` event when anything visible changed. */
  refreshInfo(): void {
    if (this.disposed) return;
    this.lastRefreshAt = this.clock();
    const info = this.info();
    const key = JSON.stringify([
      info.cwd,
      info.foreground,
      info.title,
      info.status,
      info.lastCommandExit,
      info.cols,
      info.rows,
    ]);
    if (key !== this.lastInfoKey) {
      this.lastInfoKey = key;
      this.deps.emit({ type: 'info', info });
    }
  }

  info(): SessionInfo {
    if (this.running && this.pty) {
      try {
        this.foreground = this.pty.process;
      } catch (error) {
        this.deps.logger.warn(`foreground lookup failed for ${this.id}: ${describeError(error)}`);
      }
    }
    // An OSC 7 report holds while its reporter is in front (or the process has ended); with
    // another program in front, or after the shell was replaced, the process is asked instead.
    let cwd = this.exited || this.oscCwdOwner === this.foreground ? this.oscCwd : null;
    const pid = this.pid;
    if (cwd === null && this.running && pid !== null) {
      try {
        cwd = this.deps.native.processCwd(pid);
      } catch (error) {
        this.deps.logger.warn(`cwd lookup failed for ${this.id}: ${describeError(error)}`);
      }
    }
    return {
      id: this.id,
      pid,
      file: this.file,
      cols: this.cols,
      rows: this.rows,
      cwd,
      foreground: this.foreground,
      title: this.title,
      status: this.exited ? 'exited' : 'running',
      exitCode: this.exitCode,
      exitSignal: this.exitSignal,
      lastCommandExit: this.lastCommandExit,
      restored: this.restored,
      createdAt: this.createdAt,
    };
  }

  /**
   * Serialises the screen once every byte written so far has been parsed; snapshots of this
   * session run one after another. `onStart` runs synchronously at the exact point in the output
   * stream the snapshot represents (everything before is in it, nothing after).
   */
  private capture(scrollback: number | undefined, onStart: () => void): Promise<Capture> {
    const run = (): Promise<Capture> => this.runCapture(scrollback, onStart);
    const job = this.captures.then(run, run);
    this.captures = job.catch(() => undefined);
    return job;
  }

  private async runCapture(scrollback: number | undefined, onStart: () => void): Promise<Capture> {
    if (this.disposed) throw new Error(`session ${this.id} was removed`);
    onStart();
    const size = this.afterParsed(() => ({
      cols: this.term.cols,
      rows: this.term.rows,
      lines: Math.min(this.term.buffer.normal.length, (scrollback ?? Infinity) + this.term.rows),
    }));
    // Nothing reaches the parser after the marker until the snapshot is done.
    this.held = [];
    try {
      const { cols, rows, lines } = await size;
      const parts = await serializeIncrementally(this.term, {
        ...(scrollback === undefined ? {} : { scrollback }),
        sliceMs: SERIALIZE_SLICE_MS,
        yieldNow: () =>
          new Promise((resolve) => {
            setImmediate(resolve);
          }),
        checkAlive: () => {
          if (this.disposed) throw new Error(`session ${this.id} was removed`);
        },
        tail: this.colors.serialize(),
      });
      return { cols, rows, lines, parts };
    } finally {
      this.release();
    }
  }

  /**
   * Attaches a client. From the snapshot's point in the stream on, output is buffered for it.
   * The caller must send the snapshot and the response and then call {@link goLive}
   * synchronously, so the buffered bytes follow the snapshot in order.
   */
  async attach(sink: AttachmentSink): Promise<Capture> {
    const created: Attachment[] = [];
    // A detach that arrives while this attach still waits for its turn cancels it.
    const detaches = this.detaches.get(sink.connectionId) ?? 0;
    const captured = await this.capture(undefined, () => {
      if ((this.detaches.get(sink.connectionId) ?? 0) !== detaches) return;
      const attachment: Attachment = { sink, state: 'attaching', buffered: [], unacked: 0 };
      created.push(attachment);
      this.attachments.set(sink.connectionId, attachment);
    });
    const attachment = created[0];
    if (!attachment || this.attachments.get(sink.connectionId) !== attachment) {
      throw new Error('attachment was replaced or detached while attaching');
    }
    return captured;
  }

  goLive(connectionId: number): void {
    const attachment = this.attachments.get(connectionId);
    if (attachment?.state !== 'attaching') return;
    attachment.state = 'live';
    for (const chunk of attachment.buffered.splice(0)) this.send(attachment, chunk);
    this.updateFlow();
  }

  detach(connectionId: number): void {
    this.detaches.set(connectionId, (this.detaches.get(connectionId) ?? 0) + 1);
    if (this.attachments.delete(connectionId)) this.updateFlow();
  }

  /** The connection is gone for good: nothing of it is kept. */
  forget(connectionId: number): void {
    this.detach(connectionId);
    this.detaches.delete(connectionId);
  }

  isAttached(connectionId: number): boolean {
    return this.attachments.has(connectionId);
  }

  ack(connectionId: number, bytes: number): void {
    const attachment = this.attachments.get(connectionId);
    if (!attachment) return;
    attachment.unacked = Math.max(0, attachment.unacked - bytes);
    this.updateFlow();
  }

  write(data: Uint8Array): void {
    if (!this.running || !this.pty) return;
    try {
      this.pty.write(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
    } catch (error) {
      // The process is going away; input for it is lost, nothing else is affected.
      this.deps.logger.warn(`session ${this.id}: writing input failed: ${describeError(error)}`);
    }
  }

  resize(cols: number, rows: number): void {
    this.cols = cols;
    this.rows = rows;
    if (this.running && this.pty) this.pty.resize(cols, rows);
    // Resize the headless terminal in stream order, after the output produced at the old size.
    this.afterParsed(() => {
      this.term.resize(cols, rows);
    }).catch(() => {
      // Removed meanwhile; nothing to resize.
    });
  }

  signal(signal: SessionSignal): void {
    const pid = this.pid;
    if (!this.running || pid === null)
      throw new SessionError('not-running', `session ${this.id} is not running`);
    process.kill(pid, signal);
  }

  async clear(): Promise<void> {
    await this.afterParsed(() => {
      this.term.clear();
    });
    this.dirty = true;
  }

  /**
   * Whether a dirty session's snapshot is due: once it has been quiet for `quietMs`, when it has
   * none yet, and at the latest `maxMs` after the last one. Rewriting the whole scrollback of
   * an agent that never stops printing every minute would be most of the daemon's work.
   */
  snapshotDue(quietMs: number, maxMs: number): boolean {
    if (!this.dirty) return false;
    if (this.lastSnapshotAt === null || this.exited) return true;
    const now = this.clock();
    return now - this.lastOutputAt >= quietMs || now - this.lastSnapshotAt >= maxMs;
  }

  /** A disk snapshot with at most `scrollback` rows above the screen. */
  async snapshot(scrollback: number): Promise<SnapshotData> {
    // Output after the snapshot's point in the stream makes the session dirty again.
    const captured = await this.capture(scrollback, () => {
      this.dirty = false;
      this.lastSnapshotAt = this.clock();
    });
    return {
      id: this.id,
      savedAt: this.deps.now(),
      cwd: this.info().cwd,
      file: this.file,
      title: this.title,
      ...captured,
    };
  }

  private waitForExit(timeoutMs: number): Promise<boolean> {
    if (!this.running) return Promise.resolve(true);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve(false);
      }, timeoutMs);
      this.exitWaiters.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
    });
  }

  /** The foreground process group, when it differs from the shell's own group. */
  private foregroundGroup(): number | null {
    // node-pty keeps the PTY master fd in the internal `_fd` field; it is not part of its API.
    const fd = (this.pty as unknown as { _fd?: unknown } | null)?._fd;
    if (typeof fd !== 'number' || this.pid === null) return null;
    try {
      const pgid = this.deps.native.foregroundPgid(fd);
      return pgid !== null && pgid !== this.pid ? pgid : null;
    } catch {
      return null;
    }
  }

  /** Hangs up the process (SIGHUP, SIGKILL after a grace period) and waits for it to exit. */
  async terminate(graceMs = KILL_GRACE_MS): Promise<void> {
    const pid = this.pid;
    if (this.running && pid !== null) {
      const group = this.foregroundGroup();
      const sendAll = (sig: NodeJS.Signals): void => {
        for (const target of group === null ? [pid] : [pid, -group]) {
          try {
            process.kill(target, sig);
          } catch {
            // Already gone.
          }
        }
      };
      sendAll('SIGHUP');
      if (!(await this.waitForExit(graceMs))) {
        sendAll('SIGKILL');
        await this.waitForExit(1000);
      }
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const timer of this.followUpTimers.splice(0)) clearTimeout(timer);
    if (this.trailingTimer !== null) clearTimeout(this.trailingTimer);
    this.trailingTimer = null;
    if (this.titleTimer !== null) clearTimeout(this.titleTimer);
    this.titleTimer = null;
    this.attachments.clear();
    this.held = null;
    for (const resolve of this.exitWaiters.splice(0)) resolve();
    for (const cancel of [...this.pendingParsed]) cancel();
    this.pendingParsed.clear();
    this.term.dispose();
  }
}
