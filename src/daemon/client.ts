/**
 * Node client for vtermd (used by the Electron main process and by tests).
 *
 * Ordering guarantee: data frames that follow an `attach` response are delivered to data
 * listeners only after the code awaiting `request('attach', …)` has run its synchronous
 * continuation, so a consumer can apply the snapshot before any live output.
 *
 * Attach snapshots arrive as snapshot frames ahead of the response; they are collected per
 * request and handed out as one `AttachResult`. Each frame counts as progress for the request
 * timeout, so a large snapshot over a slow link does not time out while it arrives.
 */
import { createConnection, type Socket } from 'node:net';
import {
  encodeDataFrame,
  encodeJsonFrame,
  FrameDecoder,
  KIND_DATA,
  KIND_JSON,
  MAX_DATA_CHUNK,
  type Frame,
} from '@shared/protocol/frames';
import {
  LIST_PAGE,
  PROTOCOL_VERSION,
  type AttachReply,
  type DaemonBuild,
  type SessionInfo,
  type DaemonErrorCode,
  type DaemonEvent,
  type RequestArgs,
  type RequestOp,
  type RequestResults,
  type ServerMessage,
} from '@shared/protocol/messages';

const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

/** The daemon answered a request with an error. */
export class DaemonRequestError extends Error {
  override name = 'DaemonRequestError';
  constructor(
    readonly code: DaemonErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** The running daemon speaks a different protocol version; it must be restarted. */
export class ProtocolMismatchError extends Error {
  override name = 'ProtocolMismatchError';
  constructor(
    readonly daemonProtocol: number,
    /** Pid of the mismatched daemon (0 if it did not say). */
    readonly daemonPid: number,
  ) {
    super(`session service speaks protocol ${daemonProtocol}, this app needs ${PROTOCOL_VERSION}`);
  }
}

/** Connecting failed, the connection dropped, or a request timed out. */
export class DaemonConnectionError extends Error {
  override name = 'DaemonConnectionError';
  constructor(
    message: string,
    /** errno code of the underlying socket error, e.g. ENOENT or ECONNREFUSED. */
    readonly errno?: string,
  ) {
    super(message);
  }
}

export interface ConnectOptions {
  readonly clientName?: string;
  readonly timeoutMs?: number;
  /** Default timeout of requests on this connection (15 s). */
  readonly requestTimeoutMs?: number;
  /** Protocol version announced in the handshake (tests use it to simulate old clients). */
  readonly protocol?: number;
}

interface Pending {
  readonly op: RequestOp;
  readonly resolve: (value: unknown) => void;
  readonly reject: (error: Error) => void;
  readonly timeoutMs: number;
  timer: NodeJS.Timeout;
  /** Snapshot frames received so far (attach only). */
  readonly snapshot: Uint8Array[];
}

type DataListener = (sessionId: string, data: Uint8Array) => void;
type EventListener = (event: DaemonEvent) => void;
type CloseListener = (error: Error | null) => void;

export class DaemonClient {
  private readonly pending = new Map<number, Pending>();
  private readonly dataListeners = new Set<DataListener>();
  private readonly eventListeners = new Set<EventListener>();
  private readonly closeListeners = new Set<CloseListener>();
  private readonly queue: Frame[] = [];
  private holding = false;
  private nextRid = 1;
  private closedWith: Error | null | undefined;

  private constructor(
    private readonly socket: Socket,
    private readonly decoder: FrameDecoder,
    readonly daemonPid: number,
    readonly daemonVersion: string,
    private readonly requestTimeoutMs: number,
    /** What the daemon runs from (null: a daemon from before build identities). */
    readonly daemonBuild: DaemonBuild | null = null,
  ) {
    socket.on('data', (chunk: Buffer) => {
      let frames: Frame[];
      try {
        frames = this.decoder.push(chunk);
      } catch (error) {
        this.destroy(
          new DaemonConnectionError(`malformed data from the session service: ${String(error)}`),
        );
        return;
      }
      this.queue.push(...frames);
      this.drain();
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      this.destroy(
        new DaemonConnectionError(
          `session service connection failed: ${error.message}`,
          error.code,
        ),
      );
    });
    socket.on('close', () => {
      this.destroy(new DaemonConnectionError('session service connection closed'));
    });
  }

  /** Connects and performs the handshake. */
  static connect(socketPath: string, options: ConnectOptions = {}): Promise<DaemonClient> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const socket = createConnection(socketPath);
      const decoder = new FrameDecoder();
      let settled = false;
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        reject(error);
      };
      const timer = setTimeout(() => {
        fail(new DaemonConnectionError(`connecting to ${socketPath} timed out`, 'ETIMEDOUT'));
      }, timeoutMs);
      socket.once('error', (error: NodeJS.ErrnoException) => {
        fail(
          new DaemonConnectionError(
            `cannot connect to ${socketPath}: ${error.message}`,
            error.code,
          ),
        );
      });
      socket.once('close', () => {
        fail(
          new DaemonConnectionError(
            'session service closed the connection during the handshake',
            'ECONNRESET',
          ),
        );
      });
      socket.once('connect', () => {
        socket.write(
          encodeJsonFrame({
            t: 'hello',
            protocol: options.protocol ?? PROTOCOL_VERSION,
            client: options.clientName ?? 'vterminal',
          }),
        );
      });
      const onData = (chunk: Buffer): void => {
        let frames: Frame[];
        try {
          frames = decoder.push(chunk);
        } catch (error) {
          fail(new DaemonConnectionError(`malformed handshake: ${String(error)}`));
          return;
        }
        const first = frames[0];
        if (!first) return;
        socket.off('data', onData);
        const message = first.kind === KIND_JSON ? (first.message as ServerMessage) : null;
        if (message?.t === 'reject') {
          fail(
            message.reason === 'protocol-mismatch'
              ? new ProtocolMismatchError(message.protocol, message.pid)
              : new DaemonConnectionError('session service rejected the handshake'),
          );
          return;
        }
        if (message?.t !== 'welcome') {
          fail(new DaemonConnectionError('unexpected handshake response'));
          return;
        }
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.removeAllListeners('error');
        socket.removeAllListeners('close');
        const client = new DaemonClient(
          socket,
          decoder,
          message.pid,
          message.version,
          options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
          message.build ?? null,
        );
        resolve(client);
        // Frames that arrived together with the welcome (not expected, but never drop data).
        if (frames.length > 1) {
          client.queue.push(...frames.slice(1));
          client.drain();
        }
      };
      socket.on('data', onData);
    });
  }

  get closed(): boolean {
    return this.closedWith !== undefined;
  }

  request<Op extends RequestOp>(
    op: Op,
    args: RequestArgs<Op>,
    options: { readonly timeoutMs?: number } = {},
  ): Promise<RequestResults[Op]> {
    if (this.closedWith !== undefined) {
      return Promise.reject(this.closedWith ?? new DaemonConnectionError('client closed'));
    }
    const rid = this.nextRid++;
    const timeoutMs = options.timeoutMs ?? this.requestTimeoutMs;
    return new Promise<RequestResults[Op]>((resolve, reject) => {
      this.pending.set(rid, {
        op,
        resolve: resolve as (value: unknown) => void,
        reject,
        timeoutMs,
        timer: this.armTimeout(rid, op, timeoutMs),
        snapshot: [],
      });
      this.socket.write(encodeJsonFrame({ t: 'req', rid, op, args }));
    });
  }

  private armTimeout(rid: number, op: RequestOp, timeoutMs: number): NodeJS.Timeout {
    return setTimeout(() => {
      const pending = this.pending.get(rid);
      if (!pending) return;
      this.pending.delete(rid);
      pending.reject(new DaemonConnectionError(`request ${op} timed out`, 'ETIMEDOUT'));
    }, timeoutMs);
  }

  /** Every session, page by page (`list` answers with at most LIST_PAGE). */
  async listAll(): Promise<SessionInfo[]> {
    const all: SessionInfo[] = [];
    for (;;) {
      const after = all[all.length - 1]?.id;
      const page = await this.request('list', after === undefined ? {} : { after });
      all.push(...page);
      if (page.length < LIST_PAGE) return all;
    }
  }

  /** Sends input to a session's PTY. */
  write(sessionId: string, data: Uint8Array | string): void {
    if (this.closed) return;
    const bytes = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    for (let offset = 0; offset < bytes.byteLength; offset += MAX_DATA_CHUNK) {
      this.socket.write(
        encodeDataFrame(sessionId, bytes.subarray(offset, offset + MAX_DATA_CHUNK)),
      );
    }
  }

  /** Acknowledges processed output bytes (flow control). */
  ack(sessionId: string, bytes: number): void {
    if (this.closed || bytes <= 0) return;
    this.socket.write(encodeJsonFrame({ t: 'ack', id: sessionId, bytes }));
  }

  onData(listener: DataListener): () => void {
    this.dataListeners.add(listener);
    return () => this.dataListeners.delete(listener);
  }

  onEvent(listener: EventListener): () => void {
    this.eventListeners.add(listener);
    return () => this.eventListeners.delete(listener);
  }

  /** Called once when the connection ends; `null` after a local {@link close}. */
  onClose(listener: CloseListener): () => void {
    this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(): void {
    this.destroy(null);
  }

  private drain(): void {
    while (!this.holding && this.queue.length > 0) {
      const frame = this.queue.shift() as Frame;
      if (frame.kind === KIND_DATA) {
        for (const listener of this.dataListeners) listener(frame.sessionId, frame.data);
        continue;
      }
      if (frame.kind !== KIND_JSON) {
        const pending = this.pending.get(frame.rid);
        // Late frames of a request that timed out or failed are dropped.
        if (pending?.op !== 'attach') continue;
        pending.snapshot.push(frame.data);
        clearTimeout(pending.timer);
        pending.timer = this.armTimeout(frame.rid, pending.op, pending.timeoutMs);
        continue;
      }
      const message = frame.message as ServerMessage;
      if (message.t === 'ev') {
        for (const listener of this.eventListeners) listener(message.ev);
      } else if (message.t === 'res') {
        const pending = this.pending.get(message.rid);
        if (!pending) continue;
        this.pending.delete(message.rid);
        clearTimeout(pending.timer);
        if (!message.ok) {
          pending.reject(new DaemonRequestError(message.error.code, message.error.message));
        } else if (pending.op === 'attach') {
          this.settleAttach(pending, message.result as AttachReply);
        } else {
          pending.resolve(message.result);
        }
        if (pending.op === 'attach') {
          // Let the awaiting continuation (a microtask) run before delivering live output.
          this.holding = true;
          setImmediate(() => {
            this.holding = false;
            this.drain();
          });
        }
      }
    }
  }

  /** Joins the snapshot frames of an attach request into the AttachResult callers get. */
  private settleAttach(pending: Pending, reply: AttachReply): void {
    const bytes = Buffer.concat(pending.snapshot);
    if (bytes.byteLength !== reply.snapshotBytes) {
      pending.reject(
        new DaemonConnectionError(
          `attach snapshot has ${bytes.byteLength} bytes, the session service sent ${reply.snapshotBytes}`,
        ),
      );
      return;
    }
    pending.resolve({
      info: reply.info,
      cols: reply.cols,
      rows: reply.rows,
      snapshot: bytes.toString('utf8'),
    } satisfies RequestResults['attach']);
  }

  private destroy(error: Error | null): void {
    if (this.closedWith !== undefined) return;
    this.closedWith = error;
    this.socket.destroy();
    const failure = error ?? new DaemonConnectionError('client closed');
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(failure);
    }
    this.pending.clear();
    for (const listener of this.closeListeners) listener(error);
    this.closeListeners.clear();
  }
}
