/**
 * SFTP v3 client over any byte transport (the stdio of `ssh -s … sftp`, or of a local
 * `sftp-server` in tests). Requests are pipelined: many may be outstanding, responses are
 * matched by request id. Every request has a timeout — measured as silence of the connection
 * while it is outstanding, so a deep pipeline on a slow link never times out while answers keep
 * coming — and may be cancelled with an AbortSignal (its late response is then ignored; a late
 * handle is closed). When the transport dies, every pending request fails with `unavailable` and
 * the client is closed for good — the owner opens a new one.
 */
import type { ChildProcess } from 'node:child_process';
import { HostError, type HostErrorCode } from '@shared/host/types';
import { isEntryName } from '../../hosts/treeCopy';
import {
  decodeResponse,
  decodeVersion,
  encodeInit,
  FXP,
  PacketFramer,
  request,
  type NameEntry,
  type PacketWriter,
  type Response,
  type SftpAttrs,
  SftpProtocolError,
  STATUS,
} from './codec';

export interface SftpTransport {
  send(data: Uint8Array): void;
  onData(listener: (chunk: Uint8Array) => void): void;
  /** Called once when the transport is gone (process exit, pipe closed). */
  onClose(listener: (reason: string) => void): void;
  close(): void;
}

/** Transport over a spawned process's stdin/stdout; stderr becomes the close reason. */
export function processTransport(child: ChildProcess): SftpTransport {
  const { stdin, stdout, stderr } = child;
  if (!stdin || !stdout) throw new Error('SFTP process needs piped stdin and stdout');
  let errorText = '';
  stderr?.on('data', (chunk: Buffer) => {
    errorText = (errorText + chunk.toString('utf8')).slice(-2000);
  });
  stdin.on('error', () => {
    // EPIPE when the process died; reported through 'close'.
  });
  const closeListeners: ((reason: string) => void)[] = [];
  let closed = false;
  const finish = (fallback: string): void => {
    if (closed) return;
    closed = true;
    const reason = errorText.trim() || fallback;
    for (const listener of closeListeners) listener(reason);
  };
  child.on('error', (error) => {
    finish(error.message);
  });
  child.on('close', (code, signal) => {
    finish(`sftp exited (${signal ?? String(code)})`);
  });
  return {
    send: (data) => {
      if (!closed) stdin.write(data);
    },
    onData: (listener) => {
      stdout.on('data', (chunk: Buffer) => {
        listener(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
      });
    },
    onClose: (listener) => {
      closeListeners.push(listener);
    },
    close: () => {
      stdin.end();
      child.kill('SIGTERM');
    },
  };
}

export interface RequestOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  /** Path for error messages. */
  readonly path?: string;
}

export interface SftpClientOptions {
  readonly timeoutMs?: number;
}

interface Pending {
  readonly type: number;
  readonly resolve: (response: Response) => void;
  readonly reject: (error: HostError) => void;
  readonly cleanup: () => void;
  /** When the request was sent (Date.now()). */
  readonly since: number;
  readonly timeoutMs: number;
  readonly path?: string;
}

const DEFAULT_TIMEOUT_MS = 30_000;
/** Requests whose late answer is a handle that must be closed (bounded bookkeeping). */
const HANDLE_REQUESTS: ReadonlySet<number> = new Set([FXP.OPEN, FXP.OPENDIR]);
const MAX_ABANDONED = 1024;
/** Entries one folder listing may have (a hostile server could list forever). */
export const MAX_LISTED = 1_000_000;
/** Empty READDIR batches in a row a listing tolerates before it counts as never ending. */
export const MAX_EMPTY_BATCHES = 16;

/** A handle as a map key. */
const handleKey = (handle: Uint8Array): string => Buffer.from(handle).toString('hex');

function statusCode(code: number): HostErrorCode {
  switch (code) {
    case STATUS.NO_SUCH_FILE:
      return 'not-found';
    case STATUS.PERMISSION_DENIED:
      return 'permission-denied';
    case STATUS.NO_CONNECTION:
    case STATUS.CONNECTION_LOST:
      return 'unavailable';
    case STATUS.OP_UNSUPPORTED:
      return 'invalid-argument';
    default:
      return 'io';
  }
}

/** Control characters, line separators and bidirectional overrides (spoofing in messages). */
// eslint-disable-next-line no-control-regex -- removing control characters is the point
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g;

/** A server-chosen text as it may appear in a message: one line, no control characters, short. */
export function serverText(text: string, max = 200): string {
  const clean = text.replace(UNPRINTABLE, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

/** Maps an SFTP status response to a HostError (exported for tests). */
export function statusError(code: number, message: string, path?: string): HostError {
  const clean = serverText(message);
  const text = clean !== '' ? clean : `SFTP status ${code}`;
  return new HostError(statusCode(code), path !== undefined ? `${text}: ${path}` : text, path);
}

export class SftpClient {
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  /** Last time any bytes arrived from the server (Date.now()). */
  private lastActivity = Date.now();
  /** One timer for all requests, armed for the earliest possible deadline. */
  private timer: NodeJS.Timeout | null = null;
  /** OPEN/OPENDIR requests given up (timeout, cancel): a late handle is closed at once. */
  private readonly abandoned = new Set<number>();
  /**
   * Handles open now (until their CLOSE is sent), with the empty READDIR batches in a row: a
   * server that hands out a handle that is still open would mix two files' data.
   */
  private readonly handles = new Map<string, { emptyBatches: number }>();
  private closedReason: string | null = null;
  private readonly closeListeners = new Set<(reason: string) => void>();
  private readonly framer = new PacketFramer();
  readonly extensions: ReadonlyMap<string, string>;
  private readonly timeoutMs: number;

  private constructor(
    private readonly transport: SftpTransport,
    extensions: ReadonlyMap<string, string>,
    options: SftpClientOptions,
  ) {
    this.extensions = extensions;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /** Performs the INIT/VERSION handshake. */
  static connect(transport: SftpTransport, options: SftpClientOptions = {}): Promise<SftpClient> {
    return new Promise((resolve, reject) => {
      const framer = new PacketFramer();
      let client: SftpClient | null = null;
      let settled = false;
      const timer = setTimeout(() => {
        fail(new HostError('timeout', 'the SFTP server did not answer'));
        transport.close();
      }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      const fail = (error: HostError): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(error);
      };
      transport.onClose((reason) => {
        if (client) client.handleClose(reason);
        else fail(new HostError('unavailable', reason));
      });
      transport.onData((chunk) => {
        if (client) {
          client.receive(chunk);
          return;
        }
        try {
          const packets = framer.push(chunk);
          const first = packets[0];
          if (first === undefined) return;
          const info = decodeVersion(first);
          if (info.version !== 3)
            throw new SftpProtocolError(`unsupported SFTP version ${info.version}`);
          client = new SftpClient(transport, info.extensions, options);
          settled = true;
          clearTimeout(timer);
          resolve(client);
          for (const packet of packets.slice(1)) client.handlePacket(packet);
        } catch (error) {
          fail(new HostError('io', error instanceof Error ? error.message : String(error)));
          transport.close();
        }
      });
      transport.send(encodeInit());
    });
  }

  get closed(): boolean {
    return this.closedReason !== null;
  }

  onClose(listener: (reason: string) => void): () => void {
    if (this.closedReason !== null) listener(this.closedReason);
    else this.closeListeners.add(listener);
    return () => this.closeListeners.delete(listener);
  }

  close(): void {
    this.transport.close();
    this.handleClose('closed');
  }

  private receive(chunk: Uint8Array): void {
    this.lastActivity = Date.now();
    let packets: Uint8Array[];
    try {
      packets = this.framer.push(chunk);
    } catch (error) {
      this.handleClose(error instanceof Error ? error.message : String(error));
      this.transport.close();
      return;
    }
    for (const packet of packets) this.handlePacket(packet);
  }

  private handlePacket(packet: Uint8Array): void {
    let response: Response;
    try {
      response = decodeResponse(packet);
    } catch (error) {
      this.handleClose(error instanceof Error ? error.message : String(error));
      this.transport.close();
      return;
    }
    const pending = this.pending.get(response.id);
    if (!pending) {
      // Timed out or cancelled earlier. A handle opened meanwhile must not stay open.
      if (
        this.abandoned.delete(response.id) &&
        response.type === 'handle' &&
        !this.handles.has(handleKey(response.handle))
      ) {
        this.send(FXP.CLOSE, (w) => w.bytes(response.handle)).catch(() => undefined);
      }
      return;
    }
    this.pending.delete(response.id);
    pending.cleanup();
    if (this.pending.size === 0) this.stopTimer();
    pending.resolve(response);
  }

  private handleClose(reason: string): void {
    if (this.closedReason !== null) return;
    this.closedReason = reason;
    this.stopTimer();
    this.abandoned.clear();
    this.handles.clear();
    for (const pending of this.pending.values()) {
      pending.cleanup();
      pending.reject(new HostError('unavailable', `SFTP connection lost: ${reason}`));
    }
    this.pending.clear();
    for (const listener of this.closeListeners) listener(reason);
    this.closeListeners.clear();
  }

  private abandon(id: number, type: number): void {
    if (!HANDLE_REQUESTS.has(type)) return;
    this.abandoned.add(id);
    if (this.abandoned.size > MAX_ABANDONED) {
      const oldest = this.abandoned.values().next().value;
      if (oldest !== undefined) this.abandoned.delete(oldest);
    }
  }

  private stopTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /**
   * A request times out when the connection has been silent for its timeout while it was
   * outstanding: time spent queued behind other requests on a slow link does not count as long
   * as answers keep arriving.
   */
  private deadline(pending: Pending): number {
    return Math.max(pending.since, this.lastActivity) + pending.timeoutMs;
  }

  private armTimer(): void {
    if (this.timer !== null || this.pending.size === 0) return;
    let earliest = Infinity;
    for (const pending of this.pending.values())
      earliest = Math.min(earliest, this.deadline(pending));
    this.timer = setTimeout(
      () => {
        this.timer = null;
        this.expire();
      },
      Math.max(0, earliest - Date.now()),
    );
  }

  private expire(): void {
    const now = Date.now();
    for (const [id, pending] of [...this.pending]) {
      if (now < this.deadline(pending)) continue;
      this.pending.delete(id);
      this.abandon(id, pending.type);
      pending.cleanup();
      pending.reject(
        new HostError('timeout', 'the SFTP server did not answer in time', pending.path),
      );
    }
    this.armTimer();
  }

  /** Sends one request; resolves with its response packet. */
  send(
    type: number,
    build: (writer: PacketWriter) => void,
    options: RequestOptions = {},
  ): Promise<Response> {
    if (this.closedReason !== null) {
      return Promise.reject(
        new HostError('unavailable', `SFTP connection lost: ${this.closedReason}`, options.path),
      );
    }
    const { signal, path } = options;
    if (signal?.aborted) return Promise.reject(new HostError('aborted', 'aborted', path));
    const id = this.nextId;
    this.nextId = this.nextId >= 0xffffffff ? 1 : this.nextId + 1;
    const writer = request(type, id);
    build(writer);
    return new Promise((resolve, reject) => {
      const onAbort = (): void => {
        this.pending.delete(id);
        this.abandon(id, type);
        cleanup();
        reject(new HostError('aborted', 'aborted', path));
      };
      const cleanup = (): void => {
        signal?.removeEventListener('abort', onAbort);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        type,
        resolve,
        reject,
        cleanup,
        since: Date.now(),
        timeoutMs: options.timeoutMs ?? this.timeoutMs,
        ...(path !== undefined ? { path } : {}),
      });
      this.armTimer();
      this.transport.send(writer.finish());
    });
  }

  /** Number of requests awaiting a response (tests, flow control). */
  get outstanding(): number {
    return this.pending.size;
  }

  // --- typed operations -----------------------------------------------------------------

  private async expectStatus(promise: Promise<Response>, path?: string): Promise<void> {
    const response = await promise;
    if (response.type !== 'status') throw new HostError('io', 'unexpected SFTP response', path);
    if (response.code !== STATUS.OK) throw statusError(response.code, response.message, path);
  }

  private async expect<T extends Response['type']>(
    promise: Promise<Response>,
    type: T,
    path?: string,
  ): Promise<Extract<Response, { type: T }>> {
    const response = await promise;
    if (response.type === type) return response as Extract<Response, { type: T }>;
    if (response.type === 'status') throw statusError(response.code, response.message, path);
    throw new HostError('io', 'unexpected SFTP response', path);
  }

  async stat(path: string, options: RequestOptions = {}): Promise<SftpAttrs> {
    const r = this.send(FXP.STAT, (w) => w.string(path), { ...options, path });
    return (await this.expect(r, 'attrs', path)).attrs;
  }

  async lstat(path: string, options: RequestOptions = {}): Promise<SftpAttrs> {
    const r = this.send(FXP.LSTAT, (w) => w.string(path), { ...options, path });
    return (await this.expect(r, 'attrs', path)).attrs;
  }

  async fstat(handle: Uint8Array, options: RequestOptions = {}): Promise<SftpAttrs> {
    const r = this.send(FXP.FSTAT, (w) => w.bytes(handle), options);
    return (await this.expect(r, 'attrs', options.path)).attrs;
  }

  setstat(path: string, attrs: SftpAttrs, options: RequestOptions = {}): Promise<void> {
    return this.expectStatus(
      this.send(FXP.SETSTAT, (w) => w.string(path).attrs(attrs), { ...options, path }),
      path,
    );
  }

  fsetstat(handle: Uint8Array, attrs: SftpAttrs, options: RequestOptions = {}): Promise<void> {
    return this.expectStatus(
      this.send(FXP.FSETSTAT, (w) => w.bytes(handle).attrs(attrs), options),
      options.path,
    );
  }

  async open(
    path: string,
    flags: number,
    attrs: SftpAttrs = {},
    options: RequestOptions = {},
  ): Promise<Uint8Array> {
    const r = this.send(FXP.OPEN, (w) => w.string(path).u32(flags).attrs(attrs), {
      ...options,
      path,
    });
    return this.opened((await this.expect(r, 'handle', path)).handle, path);
  }

  /** Records a handle the server gave; one that is still open is a protocol error. */
  private opened(handle: Uint8Array, path: string): Uint8Array {
    const key = handleKey(handle);
    if (this.handles.has(key))
      throw new HostError('io', 'the server handed out a handle that is still open', path);
    this.handles.set(key, { emptyBatches: 0 });
    return handle;
  }

  closeHandle(handle: Uint8Array, options: RequestOptions = {}): Promise<void> {
    // From now on the server may give this handle out again.
    this.handles.delete(handleKey(handle));
    return this.expectStatus(
      this.send(FXP.CLOSE, (w) => w.bytes(handle), options),
      options.path,
    );
  }

  /**
   * Reads up to `length` bytes; null at end of file. May return fewer bytes than asked, never
   * none (an empty reply would be asked again without end) and never more.
   */
  async read(
    handle: Uint8Array,
    offset: number,
    length: number,
    options: RequestOptions = {},
  ): Promise<Uint8Array | null> {
    const response = await this.send(
      FXP.READ,
      (w) => w.bytes(handle).u64(offset).u32(length),
      options,
    );
    if (response.type === 'data') {
      if (response.data.byteLength === 0 && length > 0)
        throw new HostError('io', 'the server answered a read with no data', options.path);
      if (response.data.byteLength > length)
        throw new HostError('io', 'the server sent more data than asked for', options.path);
      return response.data;
    }
    if (response.type === 'status' && response.code === STATUS.EOF) return null;
    if (response.type === 'status')
      throw statusError(response.code, response.message, options.path);
    throw new HostError('io', 'unexpected SFTP response', options.path);
  }

  write(
    handle: Uint8Array,
    offset: number,
    data: Uint8Array,
    options: RequestOptions = {},
  ): Promise<void> {
    return this.expectStatus(
      this.send(FXP.WRITE, (w) => w.bytes(handle).u64(offset).bytes(data), options),
      options.path,
    );
  }

  async opendir(path: string, options: RequestOptions = {}): Promise<Uint8Array> {
    const r = this.send(FXP.OPENDIR, (w) => w.string(path), { ...options, path });
    return this.opened((await this.expect(r, 'handle', path)).handle, path);
  }

  /**
   * One batch of entries; null when the listing is complete. More than MAX_EMPTY_BATCHES empty
   * batches in a row fail: a listing has to end (repeated names fail `list`, and so does size).
   */
  async readdir(
    handle: Uint8Array,
    options: RequestOptions = {},
  ): Promise<readonly NameEntry[] | null> {
    const response = await this.send(FXP.READDIR, (w) => w.bytes(handle), options);
    if (response.type === 'name') {
      const open = this.handles.get(handleKey(handle));
      if (open) open.emptyBatches = response.entries.length === 0 ? open.emptyBatches + 1 : 0;
      if (open && open.emptyBatches > MAX_EMPTY_BATCHES)
        throw new HostError('io', 'the server keeps sending empty listings', options.path);
      return response.entries;
    }
    if (response.type === 'status' && response.code === STATUS.EOF) return null;
    if (response.type === 'status')
      throw statusError(response.code, response.message, options.path);
    throw new HostError('io', 'unexpected SFTP response', options.path);
  }

  /**
   * Whole directory listing without `.` and `..`. The server is not trusted: a name that cannot
   * be one entry of a folder (empty, "/", NUL, over NAME_MAX), a name listed twice or more than
   * MAX_LISTED entries fail the listing — they would otherwise steer local writes (downloads).
   */
  async list(path: string, options: RequestOptions = {}): Promise<NameEntry[]> {
    const handle = await this.opendir(path, options);
    const entries: NameEntry[] = [];
    const seen = new Set<string>();
    try {
      for (;;) {
        const batch = await this.readdir(handle, { ...options, path });
        if (batch === null) break;
        for (const entry of batch) {
          if (entry.filename === '.' || entry.filename === '..') continue;
          if (!isEntryName(entry.filename) || seen.has(entry.filename))
            throw new HostError('io', 'the server listed an invalid file name', path);
          seen.add(entry.filename);
          entries.push(entry);
          if (entries.length > MAX_LISTED)
            throw new HostError('too-large', `more than ${MAX_LISTED} entries`, path);
        }
      }
    } finally {
      await this.closeHandle(handle, { path }).catch(() => undefined);
    }
    return entries;
  }

  remove(path: string, options: RequestOptions = {}): Promise<void> {
    return this.expectStatus(
      this.send(FXP.REMOVE, (w) => w.string(path), { ...options, path }),
      path,
    );
  }

  mkdir(path: string, attrs: SftpAttrs = {}, options: RequestOptions = {}): Promise<void> {
    return this.expectStatus(
      this.send(FXP.MKDIR, (w) => w.string(path).attrs(attrs), { ...options, path }),
      path,
    );
  }

  rmdir(path: string, options: RequestOptions = {}): Promise<void> {
    return this.expectStatus(
      this.send(FXP.RMDIR, (w) => w.string(path), { ...options, path }),
      path,
    );
  }

  async realpath(path: string, options: RequestOptions = {}): Promise<string> {
    const r = this.send(FXP.REALPATH, (w) => w.string(path), { ...options, path });
    const name = await this.expect(r, 'name', path);
    const first = name.entries[0];
    if (!first) throw new HostError('io', 'empty REALPATH response', path);
    return first.filename;
  }

  async readlink(path: string, options: RequestOptions = {}): Promise<string> {
    const r = this.send(FXP.READLINK, (w) => w.string(path), { ...options, path });
    const name = await this.expect(r, 'name', path);
    const first = name.entries[0];
    if (!first) throw new HostError('io', 'empty READLINK response', path);
    return first.filename;
  }

  /** v3 rename: fails when `to` exists. */
  rename(from: string, to: string, options: RequestOptions = {}): Promise<void> {
    return this.expectStatus(
      this.send(FXP.RENAME, (w) => w.string(from).string(to), { ...options, path: from }),
      from,
    );
  }

  /** POSIX rename (atomically replaces `to`), OpenSSH extension. */
  posixRename(from: string, to: string, options: RequestOptions = {}): Promise<void> {
    if (!this.extensions.has('posix-rename@openssh.com'))
      return Promise.reject(
        new HostError('invalid-argument', 'posix-rename is not supported', from),
      );
    return this.expectStatus(
      this.send(FXP.EXTENDED, (w) => w.string('posix-rename@openssh.com').string(from).string(to), {
        ...options,
        path: from,
      }),
      from,
    );
  }

  /** Creates `linkPath` → `target`. OpenSSH swaps the draft's argument order (target first). */
  symlink(target: string, linkPath: string, options: RequestOptions = {}): Promise<void> {
    return this.expectStatus(
      this.send(FXP.SYMLINK, (w) => w.string(target).string(linkPath), {
        ...options,
        path: linkPath,
      }),
      linkPath,
    );
  }

  /** fsync@openssh.com when offered (no-op otherwise). */
  async fsync(handle: Uint8Array, options: RequestOptions = {}): Promise<void> {
    if (!this.extensions.has('fsync@openssh.com')) return;
    await this.expectStatus(
      this.send(FXP.EXTENDED, (w) => w.string('fsync@openssh.com').bytes(handle), options),
      options.path,
    );
  }

  /** limits@openssh.com: maximum read/write lengths, when offered. */
  async limits(): Promise<{ readonly maxRead: number; readonly maxWrite: number } | null> {
    if (!this.extensions.has('limits@openssh.com')) return null;
    const response = await this.send(FXP.EXTENDED, (w) => w.string('limits@openssh.com'));
    if (response.type !== 'extended') return null;
    const reader = response.payload;
    reader.u64(); // max packet length
    const maxRead = reader.u64();
    const maxWrite = reader.u64();
    return { maxRead, maxWrite };
  }
}
