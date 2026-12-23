/**
 * The vtermd server: unix socket listener, handshake, request dispatch, events, idle tracking and
 * periodic snapshots. Has no process-global side effects (no signal handlers, no exit) apart from
 * a momentary umask while binding the socket; `main.ts` wires it to the real process.
 */
import {
  accessSync,
  chmodSync,
  constants,
  lstatSync,
  mkdirSync,
  statSync,
  unlinkSync,
} from 'node:fs';
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import {
  encodeDataFrame,
  encodeJsonFrame,
  encodeSnapshotFrame,
  FrameDecoder,
  FrameError,
  KIND_DATA,
  KIND_JSON,
  MAX_DATA_CHUNK,
  type Frame,
} from '@shared/protocol/frames';
import {
  ackSchema,
  helloSchema,
  PROTOCOL_VERSION,
  requestArgSchemas,
  requestEnvelopeSchema,
  type DaemonBuild,
  type DaemonErrorCode,
  type DaemonEvent,
  type RequestArgs,
  type RequestOp,
  type ServerMessage,
  type WireResults,
  LIST_PAGE,
} from '@shared/protocol/messages';
import { homeLayout, MAX_SOCKET_PATH_BYTES } from '@shared/protocol/paths';
import * as v from '@shared/schema';
import { describeError, type Logger } from './log';
import type { NativeApi } from './native';
import { RestoreError, Session, SessionError, type AttachmentSink } from './session';
import { byteLength, MAX_SNAPSHOT_BYTES, SnapshotStore } from './snapshots';

const HANDSHAKE_TIMEOUT_MS = 5000;
/**
 * Disk snapshots keep at most this many rows of scrollback (a reboot restore needs the recent
 * past, not an unbounded file); attach snapshots always carry the whole buffer.
 */
export const DISK_SCROLLBACK_ROWS = 20_000;
/** A snapshot being sent waits for the socket to drain above this many buffered bytes. */
const SNAPSHOT_SEND_HIGH_WATER = 1024 * 1024;
/** Longest stretch spent encoding snapshot frames before other work gets a turn. */
const SNAPSHOT_SEND_SLICE_MS = 4;
/**
 * At most this many sessions (far beyond the system's PTY limit), and `list` answers in pages of
 * LIST_PAGE, so no reply can approach the frame limit (an info is at most ~40 KB).
 */
export const MAX_SESSIONS = 1000;
/**
 * How many of a too-large snapshot's `lines` rows fit in `max` bytes, given that all of them
 * took `bytes`: proportionally, with 5 % to spare for rows of unequal size.
 */
export function rowsThatFit(lines: number, bytes: number, max: number): number {
  if (bytes <= 0) return lines;
  return Math.max(0, Math.floor(((lines * max) / bytes) * 0.95));
}

/** At shutdown, how long creates (restores) still running get to end their sessions. */
const CREATE_SETTLE_MS = 5000;

export type ExitReason = 'idle' | 'shutdown';

export interface DaemonOptions {
  readonly home: string;
  readonly native: NativeApi;
  readonly logger: Logger;
  readonly version: string;
  /** What this daemon runs from, told to every client in the welcome. */
  readonly build?: DaemonBuild;
  /** Exit after this long with no running session and no client. */
  readonly idleMs: number;
  /** At most this many sessions (MAX_SESSIONS by default). */
  readonly maxSessions?: number;
  /**
   * Dirty sessions are snapshotted to disk about this long after new output; one that prints
   * without a pause, once it is quiet or five times this long after its last snapshot.
   */
  readonly snapshotIntervalMs: number;
  /** Called when the daemon wants its process to end (after snapshots have been handled). */
  readonly onExit: (reason: ExitReason) => void;
  /** Peer uid lookup; defaults to getpeereid via the native addon. */
  readonly getPeerUid?: (socket: Socket) => number;
  /** Only peers with this uid may connect; defaults to our own uid. */
  readonly expectedUid?: number;
  readonly now?: () => number;
  /** Monotonic time of the sessions' throttles; defaults to performance.now. */
  readonly monotonic?: () => number;
}

export interface Daemon {
  readonly socketPath: string;
  /** Binds the socket. `running` means another live daemon already owns it. */
  start(): Promise<'listening' | 'running'>;
  /**
   * Stops accepting connections and removes the socket, so that a client arriving from now on
   * starts a fresh daemon instead of attaching to this one while it shuts down.
   */
  stopAccepting(): void;
  /** Writes a snapshot of every session to disk. */
  snapshotAll(): Promise<void>;
  /** Hangs up every session's process and waits (bounded) for them to exit. */
  terminateAll(graceMs?: number): Promise<void>;
  /** Stops listening, disconnects all clients and cancels timers. */
  close(): void;
}

/** Error texts in replies are cut to this (they may quote paths). */
const MAX_ERROR_MESSAGE = 4096;

class DaemonError extends Error {
  constructor(
    readonly code: DaemonErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Node exposes no API for a socket's file descriptor; `_handle.fd` of a unix-domain Pipe handle
 * is the only way to reach it (needed for getpeereid). Isolated here on purpose.
 */
function socketFd(socket: Socket): number {
  const fd = (socket as unknown as { _handle?: { fd?: unknown } })._handle?.fd;
  if (typeof fd !== 'number' || fd < 0) throw new Error('socket has no file descriptor');
  return fd;
}

function canConnect(path: string): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createConnection(path);
    const done = (result: boolean): void => {
      probe.destroy();
      resolve(result);
    };
    probe.setTimeout(1000, () => {
      done(false);
    });
    probe.once('connect', () => {
      done(true);
    });
    probe.once('error', () => {
      done(false);
    });
  });
}

let nextConnectionId = 1;

class Connection implements AttachmentSink {
  readonly connectionId = nextConnectionId++;
  readonly decoder = new FrameDecoder();
  state: 'handshake' | 'ready' | 'closed' = 'handshake';
  subscribed = false;
  handshakeTimer: NodeJS.Timeout | null = null;

  constructor(readonly socket: Socket) {}

  /** A method (not a getter) so callers re-check after calls that may close the connection. */
  isClosed(): boolean {
    return this.state === 'closed';
  }

  /** False when the message could not be encoded (it is then not sent). */
  sendJson(message: ServerMessage): boolean {
    if (this.state === 'closed' || this.socket.destroyed) return true;
    let frame: Uint8Array;
    try {
      frame = encodeJsonFrame(message);
    } catch (error) {
      if (error instanceof FrameError) return false;
      throw error;
    }
    this.socket.write(frame);
    return true;
  }

  sendSnapshot(rid: number, chunk: Uint8Array): void {
    if (this.state === 'closed' || this.socket.destroyed) return;
    this.socket.write(encodeSnapshotFrame(rid, chunk));
  }

  /** Resolves once the socket's buffer has drained (or the connection is gone). */
  drained(): Promise<void> {
    if (this.isClosed() || this.socket.writableLength === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = (): void => {
        this.socket.off('drain', done);
        this.socket.off('close', done);
        resolve();
      };
      this.socket.on('drain', done);
      this.socket.on('close', done);
    });
  }

  sendData(sessionId: string, chunk: Uint8Array): void {
    if (this.state === 'closed' || this.socket.destroyed) return;
    this.socket.write(encodeDataFrame(sessionId, chunk));
  }

  writableLength(): number {
    return this.socket.writableLength;
  }

  /** Sends a final message and closes gracefully. */
  endWith(message: ServerMessage): void {
    this.sendJson(message);
    this.state = 'closed';
    this.socket.end();
  }
}

export function createDaemon(options: DaemonOptions): Daemon {
  const { native, logger, version, idleMs, snapshotIntervalMs, onExit } = options;
  const now = options.now ?? Date.now;
  const maxSessions = options.maxSessions ?? MAX_SESSIONS;
  const expectedUid = options.expectedUid ?? process.getuid?.() ?? -1;
  const getPeerUid = options.getPeerUid ?? ((socket: Socket) => native.peerUid(socketFd(socket)));
  const layout = homeLayout(options.home);
  const store = new SnapshotStore(layout.sessionsDir, logger);
  const sessions = new Map<string, Session>();
  const connections = new Set<Connection>();
  let server: Server | null = null;
  let idleTimer: NodeJS.Timeout | null = null;
  let snapshotTimer: NodeJS.Timeout | null = null;
  let stopping = false;

  function emit(event: DaemonEvent): void {
    for (const conn of connections) {
      if (conn.subscribed && conn.state === 'ready' && !conn.sendJson({ t: 'ev', ev: event })) {
        // Inputs are capped where they enter, so this means a bug; never let it break a session.
        logger.error(`dropped a ${event.type} event that is too large to send`);
      }
    }
  }

  /**
   * Closes the listening socket at once. Closing a unix-socket server unlinks its path
   * synchronously, so from here on a client sees "not running" and starts a new daemon.
   * Existing connections are not affected.
   */
  function stopAccepting(): void {
    const srv = server;
    server = null;
    srv?.close();
  }

  function checkIdle(): void {
    const idle = connections.size === 0 && ![...sessions.values()].some((s) => s.running);
    if (idle && idleTimer === null && !stopping && server !== null) {
      idleTimer = setTimeout(() => {
        idleTimer = null;
        logger.info('idle timeout reached, exiting');
        // Stop accepting first: a client that connects now must get a fresh daemon.
        stopping = true;
        stopAccepting();
        void snapshotAll().finally(() => {
          onExit('idle');
        });
      }, idleMs);
    } else if (!idle && idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  }

  async function writeSnapshot(session: Session): Promise<void> {
    let written = false;
    try {
      const snapshot = await session.snapshot(DISK_SCROLLBACK_ROWS);
      const outcome = await store.write(snapshot);
      written = outcome === 'written';
      if (outcome !== 'too-large') return;
      // Very wide, very colourful rows: keep proportionally fewer of the rows it covered, by its
      // real UTF-8 size (not a guessed bytes-per-character, which kept a third of what fits).
      const fit = rowsThatFit(snapshot.lines, await byteLength(snapshot.parts), MAX_SNAPSHOT_BYTES);
      const scrollback = Math.max(0, fit - snapshot.rows);
      const retry = await store.write(await session.snapshot(scrollback));
      written = retry === 'written';
      if (retry === 'too-large') {
        // Retrying would fail the same way; the last good snapshot stays.
        written = true;
        logger.warn(
          `snapshot of ${session.id} too large even with ${scrollback} rows; not written`,
        );
      }
    } catch (error) {
      logger.warn(`snapshot of ${session.id} failed: ${describeError(error)}`);
    } finally {
      // The snapshot on disk is still the old one: try again later.
      if (!written && sessions.get(session.id) === session) {
        session.dirty = true;
        scheduleSnapshot();
      }
    }
  }

  async function snapshotAll(): Promise<void> {
    await Promise.all([...sessions.values()].map((s) => writeSnapshot(s)));
  }

  /** Dirty sessions that keep printing wait until they are quiet (see `Session.snapshotDue`). */
  const quietMs = snapshotIntervalMs / 6;
  const maxSnapshotAgeMs = snapshotIntervalMs * 5;

  function scheduleSnapshot(delay = snapshotIntervalMs): void {
    if (snapshotTimer !== null || stopping) return;
    snapshotTimer = setTimeout(() => {
      snapshotTimer = null;
      const dirty = [...sessions.values()].filter((s) => s.dirty);
      const due = dirty.filter((s) => s.snapshotDue(quietMs, maxSnapshotAgeMs));
      if (due.length < dirty.length) scheduleSnapshot(quietMs);
      void Promise.all(due.map((s) => writeSnapshot(s)));
    }, delay);
  }

  function getSession(id: string): Session {
    const session = sessions.get(id);
    if (!session) throw new DaemonError('not-found', `no session ${id}`);
    return session;
  }

  async function removeSession(session: Session): Promise<void> {
    if (sessions.get(session.id) !== session) return;
    sessions.delete(session.id);
    await session.terminate();
    session.dispose();
    await store.remove(session.id);
    emit({ type: 'removed', id: session.id });
    logger.info(`session ${session.id} removed`);
    checkIdle();
  }

  /**
   * Sessions being created (a restore can take a while): a second create waits for the first and
   * is then answered as if it had come later — `exists`, or its own try when the first failed.
   * Exactly one caller creates the session.
   */
  const creating = new Map<string, Promise<Session>>();
  /**
   * Ids whose create (restore) was overtaken by a kill or a shutdown: the session it makes is
   * ended before anyone sees it, so a closed tab's shell never keeps running unseen.
   */
  const cancelled = new Set<string>();

  const isStopping = (): boolean => stopping;

  /** Waits for a running create of `id` after cancelling it; true if there was one. */
  async function cancelCreate(id: string): Promise<boolean> {
    const pending = creating.get(id);
    if (!pending) return false;
    cancelled.add(id);
    await pending.catch(() => undefined);
    return true;
  }

  function createSession(args: RequestArgs<'create'>): Promise<Session> {
    const pending = creating.get(args.id);
    if (pending) {
      return pending.then(
        () => {
          throw new DaemonError('exists', `session ${args.id} already exists`);
        },
        () => createSession(args),
      );
    }
    const job = createSessionNow(args).finally(() => {
      creating.delete(args.id);
    });
    creating.set(args.id, job);
    return job;
  }

  async function createSessionNow(args: RequestArgs<'create'>): Promise<Session> {
    if (stopping) throw new DaemonError('stopping', 'the session service is shutting down');
    if (sessions.has(args.id)) throw new DaemonError('exists', `session ${args.id} already exists`);
    if (sessions.size >= maxSessions) {
      throw new DaemonError('limit', `at most ${maxSessions} sessions can run at once`);
    }
    try {
      if (!statSync(args.spec.cwd).isDirectory()) throw new Error('not a directory');
    } catch (error) {
      throw new DaemonError(
        'spawn-failed',
        `working directory ${args.spec.cwd} is unusable: ${describeError(error)}`,
      );
    }
    try {
      accessSync(args.spec.file, constants.X_OK);
    } catch {
      throw new DaemonError('spawn-failed', `${args.spec.file} is not an executable file`);
    }
    const restore = args.restore ? await store.read(args.id) : 'missing';
    if (restore === 'unusable') await store.moveAside(args.id);
    const deps = {
      native,
      logger,
      now,
      ...(options.monotonic ? { monotonic: options.monotonic } : {}),
      emit,
      onDirty: () => {
        scheduleSnapshot();
      },
      onExit: (s: Session) => {
        if (sessions.get(s.id) !== s) return;
        logger.info(`session ${s.id} exited`);
        void writeSnapshot(s);
        checkIdle();
      },
    };
    let session: Session;
    try {
      session = await Session.create(args, deps, typeof restore === 'string' ? null : restore);
    } catch (error) {
      if (!(error instanceof RestoreError)) throw error;
      // Never retried forever: the snapshot goes aside and the user gets a fresh shell.
      logger.warn(`session ${args.id}: ${error.message}`);
      await store.moveAside(args.id);
      session = await Session.create(args, deps, null);
    }
    // (Read through a function: `stopping` may have changed during the awaits above.)
    const shuttingDown = isStopping();
    if (cancelled.delete(args.id) || shuttingDown) {
      // Ended (kill, shutdown) while it was being created or restored: nobody may see it.
      await session.terminate(0);
      session.dispose();
      if (!shuttingDown) await store.remove(args.id);
      throw shuttingDown
        ? new DaemonError('stopping', 'the session service is shutting down')
        : new DaemonError('not-found', `session ${args.id} was ended while it was being created`);
    }
    if (sessions.has(args.id)) {
      // Created concurrently by another request while we were replaying the snapshot.
      await session.terminate(0);
      session.dispose();
      throw new DaemonError('exists', `session ${args.id} already exists`);
    }
    sessions.set(args.id, session);
    logger.info(
      `session ${args.id} created (pid ${String(session.pid)}${session.restored ? ', restored' : ''})`,
    );
    checkIdle();
    return session;
  }

  interface Handled {
    readonly result: WireResults[RequestOp];
    /** Runs synchronously right after the response has been written. */
    readonly after?: () => void;
  }

  /**
   * Sends an attach snapshot as snapshot frames of request `rid`, waiting for the socket to
   * drain when the peer reads slowly and letting other work run between frames. Returns the
   * number of bytes sent.
   */
  async function sendSnapshot(
    conn: Connection,
    rid: number,
    parts: readonly string[],
  ): Promise<number> {
    let total = 0;
    let batch: Buffer[] = [];
    let batchBytes = 0;
    let sliceStart = performance.now();
    const flush = async (): Promise<void> => {
      const chunk = Buffer.concat(batch);
      batch = [];
      batchBytes = 0;
      for (let offset = 0; offset < chunk.byteLength; offset += MAX_DATA_CHUNK) {
        conn.sendSnapshot(rid, chunk.subarray(offset, offset + MAX_DATA_CHUNK));
      }
      total += chunk.byteLength;
      if (conn.writableLength() > SNAPSHOT_SEND_HIGH_WATER) {
        await conn.drained();
        sliceStart = performance.now();
      } else if (performance.now() - sliceStart >= SNAPSHOT_SEND_SLICE_MS) {
        await new Promise((resolve) => setImmediate(resolve));
        sliceStart = performance.now();
      }
      if (conn.isClosed()) throw new Error('the client went away during attach');
    };
    for (const part of parts) {
      const encoded = Buffer.from(part, 'utf8');
      batch.push(encoded);
      batchBytes += encoded.byteLength;
      if (batchBytes >= MAX_DATA_CHUNK) await flush();
    }
    if (batchBytes > 0) await flush();
    return total;
  }

  /** `a` has already been validated against `requestArgSchemas[op]` by the caller. */
  async function handle(
    conn: Connection,
    rid: number,
    op: RequestOp,
    a: unknown,
  ): Promise<Handled> {
    switch (op) {
      case 'create': {
        const session = await createSession(a as RequestArgs<'create'>);
        return { result: session.info() };
      }
      case 'attach': {
        const session = getSession((a as RequestArgs<'attach'>).id);
        const { cols, rows, parts } = await session.attach(conn);
        const snapshotBytes = await sendSnapshot(conn, rid, parts);
        if (!session.isAttached(conn.connectionId)) {
          throw new Error('attachment was replaced or detached while attaching');
        }
        return {
          result: { info: session.info(), cols, rows, snapshotBytes },
          after: () => {
            session.goLive(conn.connectionId);
          },
        };
      }
      case 'detach': {
        sessions.get((a as RequestArgs<'detach'>).id)?.detach(conn.connectionId);
        return { result: null };
      }
      case 'resize': {
        const r = a as RequestArgs<'resize'>;
        getSession(r.id).resize(r.cols, r.rows);
        return { result: null };
      }
      case 'signal': {
        const r = a as RequestArgs<'signal'>;
        getSession(r.id).signal(r.signal);
        return { result: null };
      }
      case 'kill': {
        const { id } = a as RequestArgs<'kill'>;
        // A create still running for it is cancelled and waited for: the kill wins.
        const wasCreating = await cancelCreate(id);
        const session = sessions.get(id);
        if (!session && wasCreating) return { result: null };
        await removeSession(getSession(id));
        return { result: null };
      }
      case 'clear': {
        await getSession((a as RequestArgs<'clear'>).id).clear();
        return { result: null };
      }
      case 'info':
        return { result: getSession((a as RequestArgs<'info'>).id).info() };
      case 'list': {
        const { after } = a as RequestArgs<'list'>;
        const page = [...sessions.keys()]
          .sort()
          .filter((id) => after === undefined || id > after)
          .slice(0, LIST_PAGE);
        return { result: page.flatMap((id) => sessions.get(id)?.info() ?? []) };
      }
      case 'subscribe':
        conn.subscribed = true;
        return { result: null };
      case 'stats': {
        const memory = process.memoryUsage();
        return {
          result: {
            pid: process.pid,
            protocol: PROTOCOL_VERSION,
            rss: memory.rss,
            heapUsed: memory.heapUsed,
            sessions: sessions.size,
            clients: connections.size,
            pausedSessions: [...sessions.values()].filter((s) => s.isPaused).length,
          },
        };
      }
      case 'shutdown': {
        const { endSessions } = a as RequestArgs<'shutdown'>;
        return {
          result: null,
          after: () => {
            stopping = true;
            logger.info(`shutdown requested (endSessions=${String(endSessions)})`);
            // Stop accepting first: a client that connects now must get a fresh daemon.
            stopAccepting();
            // Creates still running end their sessions themselves (stopping): wait for them.
            const creates = Promise.all([...creating.values()].map((job) => job.catch(() => null)));
            const work = creates.then(() =>
              endSessions
                ? Promise.all([...sessions.values()].map((s) => removeSession(s))).then(() =>
                    store.removeAll(),
                  )
                : snapshotAll(),
            );
            void work.finally(() => {
              onExit('shutdown');
            });
          },
        };
      }
      default: {
        const unreachable: never = op;
        throw new DaemonError('bad-request', `unknown op ${String(unreachable)}`);
      }
    }
  }

  function errorCode(error: unknown): DaemonErrorCode {
    if (error instanceof DaemonError || error instanceof SessionError) return error.code;
    return 'internal';
  }

  function onRequest(conn: Connection, message: unknown): void {
    const envelope = v.parse(requestEnvelopeSchema, message);
    if (!envelope.ok) {
      const rid = (message as { rid?: unknown }).rid;
      if (typeof rid === 'number' && Number.isInteger(rid) && rid >= 0) {
        conn.sendJson({
          t: 'res',
          rid,
          ok: false,
          error: { code: 'bad-request', message: v.formatIssues(envelope.issues) },
        });
        return;
      }
      throw new Error(`malformed request: ${v.formatIssues(envelope.issues)}`);
    }
    const { rid, op } = envelope.value;
    const args = v.parse(requestArgSchemas[op], envelope.value.args ?? {});
    if (!args.ok) {
      conn.sendJson({
        t: 'res',
        rid,
        ok: false,
        error: { code: 'bad-request', message: `${op}: ${v.formatIssues(args.issues)}` },
      });
      return;
    }
    // Every request is answered: with its result, or with a typed error.
    const fail = (error: unknown): void => {
      const code = errorCode(error);
      if (code === 'internal') logger.error(`${op} failed: ${describeError(error)}`);
      const message = error instanceof Error ? error.message : String(error);
      conn.sendJson({
        t: 'res',
        rid,
        ok: false,
        error: { code, message: message.slice(0, MAX_ERROR_MESSAGE) },
      });
    };
    handle(conn, rid, op, args.value)
      .then(({ result, after }) => {
        if (!conn.sendJson({ t: 'res', rid, ok: true, result })) {
          fail(new DaemonError('internal', `the ${op} result is too large to send`));
          return;
        }
        try {
          after?.();
        } catch (error) {
          logger.error(`${op} follow-up failed: ${describeError(error)}`);
        }
      }, fail)
      .catch((error: unknown) => {
        logger.error(`answering ${op} failed: ${describeError(error)}`);
      });
  }

  function onHandshake(conn: Connection, frame: Frame): void {
    const hello = frame.kind === KIND_JSON ? v.parse(helloSchema, frame.message) : null;
    if (!hello?.ok) {
      conn.endWith({
        t: 'reject',
        reason: 'bad-hello',
        protocol: PROTOCOL_VERSION,
        pid: process.pid,
      });
      return;
    }
    if (hello.value.protocol !== PROTOCOL_VERSION) {
      logger.warn(
        `rejected client ${hello.value.client} speaking protocol ${hello.value.protocol}`,
      );
      conn.endWith({
        t: 'reject',
        reason: 'protocol-mismatch',
        protocol: PROTOCOL_VERSION,
        pid: process.pid,
      });
      return;
    }
    if (conn.handshakeTimer) clearTimeout(conn.handshakeTimer);
    conn.handshakeTimer = null;
    conn.state = 'ready';
    conn.sendJson({
      t: 'welcome',
      protocol: PROTOCOL_VERSION,
      pid: process.pid,
      version,
      ...(options.build ? { build: options.build } : {}),
    });
  }

  function onFrame(conn: Connection, frame: Frame): void {
    if (conn.state === 'handshake') {
      onHandshake(conn, frame);
      return;
    }
    if (frame.kind === KIND_DATA) {
      sessions.get(frame.sessionId)?.write(frame.data);
      return;
    }
    if (frame.kind !== KIND_JSON) throw new Error('clients do not send snapshot frames');
    const message = frame.message as { t?: unknown } | null;
    if (typeof message === 'object' && message !== null && message.t === 'ack') {
      const ack = v.parse(ackSchema, message);
      if (!ack.ok) throw new Error(`malformed ack: ${v.formatIssues(ack.issues)}`);
      sessions.get(ack.value.id)?.ack(conn.connectionId, ack.value.bytes);
      return;
    }
    if (typeof message === 'object' && message !== null && message.t === 'req') {
      onRequest(conn, message);
      return;
    }
    throw new Error('unknown control message');
  }

  function dropConnection(conn: Connection, reason: string | null): void {
    if (reason) logger.warn(`dropping connection ${conn.connectionId}: ${reason}`);
    conn.state = 'closed';
    conn.socket.destroy();
  }

  function onConnection(socket: Socket): void {
    let uid: number;
    try {
      uid = getPeerUid(socket);
    } catch (error) {
      logger.warn(`peer uid lookup failed: ${describeError(error)}`);
      socket.destroy();
      return;
    }
    if (uid !== expectedUid) {
      logger.warn(`rejected connection from uid ${uid}`);
      socket.destroy();
      return;
    }
    const conn = new Connection(socket);
    connections.add(conn);
    checkIdle();
    conn.handshakeTimer = setTimeout(() => {
      dropConnection(conn, 'handshake timeout');
    }, HANDSHAKE_TIMEOUT_MS);

    socket.on('data', (chunk: Buffer) => {
      if (conn.isClosed()) return;
      try {
        for (const frame of conn.decoder.push(chunk)) {
          if (conn.isClosed()) break;
          onFrame(conn, frame);
        }
      } catch (error) {
        dropConnection(conn, describeError(error));
      }
    });
    socket.on('drain', () => {
      for (const session of sessions.values()) {
        if (session.isAttached(conn.connectionId)) session.updateFlow();
      }
    });
    socket.on('error', (error) => {
      if (
        (error as NodeJS.ErrnoException).code !== 'EPIPE' &&
        (error as NodeJS.ErrnoException).code !== 'ECONNRESET'
      ) {
        logger.warn(`connection ${conn.connectionId} error: ${describeError(error)}`);
      }
    });
    socket.on('close', () => {
      conn.state = 'closed';
      if (conn.handshakeTimer) clearTimeout(conn.handshakeTimer);
      connections.delete(conn);
      for (const session of sessions.values()) session.forget(conn.connectionId);
      checkIdle();
    });
  }

  function prepareDirectories(): void {
    mkdirSync(layout.home, { recursive: true, mode: 0o700 });
    let stat;
    try {
      stat = lstatSync(layout.runDir);
    } catch {
      mkdirSync(layout.runDir, { mode: 0o700 });
      stat = lstatSync(layout.runDir);
    }
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`${layout.runDir} must be a real directory`);
    }
    if (stat.uid !== expectedUid) {
      throw new Error(`${layout.runDir} is owned by uid ${stat.uid}, expected ${expectedUid}`);
    }
    if ((stat.mode & 0o777) !== 0o700) chmodSync(layout.runDir, 0o700);
  }

  function listen(srv: Server): Promise<void> {
    return new Promise((resolve, reject) => {
      // The socket inherits the umask at bind time; 0o177 makes it 0600 from the first instant.
      const previous = process.umask(0o177);
      const restore = (): void => {
        process.umask(previous);
      };
      srv.once('error', (error) => {
        restore();
        reject(error);
      });
      srv.listen(layout.socket, () => {
        restore();
        resolve();
      });
    });
  }

  return {
    socketPath: layout.socket,

    async start() {
      if (Buffer.byteLength(layout.socket) > MAX_SOCKET_PATH_BYTES) {
        throw new Error(
          `socket path is too long (${Buffer.byteLength(layout.socket)} > ${MAX_SOCKET_PATH_BYTES} bytes): ${layout.socket}`,
        );
      }
      prepareDirectories();
      let exists = true;
      try {
        lstatSync(layout.socket);
      } catch {
        exists = false;
      }
      if (exists) {
        if (await canConnect(layout.socket)) return 'running';
        unlinkSync(layout.socket);
      }
      const srv = createServer(onConnection);
      try {
        await listen(srv);
      } catch (error) {
        if (
          (error as NodeJS.ErrnoException).code === 'EADDRINUSE' &&
          (await canConnect(layout.socket))
        ) {
          return 'running';
        }
        throw error;
      }
      srv.on('error', (error) => {
        logger.error(`server error: ${describeError(error)}`);
      });
      chmodSync(layout.socket, 0o600);
      server = srv;
      logger.info(
        `listening on ${layout.socket} (pid ${process.pid}, protocol ${PROTOCOL_VERSION})`,
      );
      // Temporary files of snapshot writes a crashed daemon never finished.
      void store.sweepTemporaryFiles();
      checkIdle();
      return 'listening';
    },

    snapshotAll,

    stopAccepting() {
      stopping = true;
      stopAccepting();
    },

    async terminateAll(graceMs) {
      // Creates still running end their own sessions (stopping); wait for that, bounded.
      await Promise.race([
        Promise.all([...creating.values()].map((job) => job.catch(() => null))),
        new Promise((resolve) => setTimeout(resolve, CREATE_SETTLE_MS)),
      ]);
      await Promise.all([...sessions.values()].map((s) => s.terminate(graceMs)));
    },

    close() {
      stopping = true;
      if (idleTimer) clearTimeout(idleTimer);
      if (snapshotTimer) clearTimeout(snapshotTimer);
      idleTimer = null;
      snapshotTimer = null;
      for (const conn of connections) dropConnection(conn, null);
      stopAccepting();
      for (const session of sessions.values()) session.dispose();
      sessions.clear();
    },
  };
}
