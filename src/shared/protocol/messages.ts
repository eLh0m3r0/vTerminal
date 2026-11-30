/**
 * vtermd control messages (JSON frames). Bump PROTOCOL_VERSION on any incompatible change; the
 * handshake rejects mismatches and the app then offers to restart the session service.
 *
 * Connection lifecycle:
 *   client → hello{protocol}            server → welcome | reject (then closes)
 *   client → req{rid, op, args}         server → res{rid, ok, result | error}
 *   client → ack{id, bytes}             (flow control, no response)
 *   server → ev{...}                    (only to clients that sent op "subscribe")
 *   data frames both ways               (PTY output / PTY input), see ./frames.ts
 *
 * Attach semantics: the daemon sends an exact snapshot of the session (screen, scrollback, modes,
 * cursor) as snapshot frames tagged with the request id (see ./frames.ts), then the `attach`
 * response (`AttachReply`, which says how many snapshot bytes there were); every PTY output byte
 * produced after the snapshot follows as data frames on the same connection, in order. The client
 * library reassembles this into one `AttachResult`. Output is flow controlled per attached
 * client: the daemon stops reading the PTY while any attached client has more than
 * FLOW_HIGH_WATERMARK unacknowledged bytes and resumes below FLOW_LOW_WATERMARK.
 *
 * Every request is answered, with a result or a typed error. Strings a program controls (title,
 * cwd, notification texts) are capped where they enter the daemon, so no message is ever large.
 *
 * Versions: 2 added the `signal` event; 3 streams attach snapshots in snapshot frames (the
 * snapshot used to be a string inside the response, which failed beyond the frame limit) and
 * added the `stopping` error code; 4 pages `list` (LIST_PAGE, `after`), caps the number of
 * sessions (`limit`), carries the full terminal state in snapshots and holds a `create` of a
 * session still being created (restored) until that is done, then answers `exists` — never a
 * second session.
 */
import type { TerminalSignal } from '../agents/signals';
import * as v from '../schema';

export const PROTOCOL_VERSION = 4;
/** `list` answers with at most this many sessions, sorted by id; page with `after`. */
export const LIST_PAGE = 100;
export const FLOW_HIGH_WATERMARK = 1024 * 1024;
export const FLOW_LOW_WATERMARK = 256 * 1024;

export const SIGNALS = [
  'SIGINT',
  'SIGTERM',
  'SIGHUP',
  'SIGKILL',
  'SIGQUIT',
  'SIGTSTP',
  'SIGCONT',
] as const;
export type SessionSignal = (typeof SIGNALS)[number];

const sessionId = v.id();
const cols = v.number({ int: true, min: 2, max: 2000 });
const rows = v.number({ int: true, min: 1, max: 1000 });

export const spawnSpecSchema = v.object({
  file: v.absolutePath(),
  args: v.array(v.string({ max: 32_768 }), { max: 256 }),
  cwd: v.absolutePath(),
  env: v.record(v.string({ max: 131_072 }), { maxKeys: 4096 }),
  cols,
  rows,
});
export type SpawnSpec = v.Infer<typeof spawnSpecSchema>;

export const helloSchema = v.object({
  t: v.literal('hello'),
  protocol: v.number({ int: true, min: 0 }),
  client: v.string({ max: 100 }),
});

const createArgs = v.object({
  id: sessionId,
  spec: spawnSpecSchema,
  scrollback: v.number({ int: true, min: 0, max: 1_000_000 }),
  /**
   * Recreate a session that existed before a reboot: the daemon loads the snapshot stored under
   * the same id, replays it into the new session followed by `banner`, then starts the process.
   */
  restore: v.optional(v.object({ banner: v.string({ max: 1000 }) })),
});
export type CreateArgs = v.Infer<typeof createArgs>;

const idArgs = v.object({ id: sessionId });
const resizeArgs = v.object({ id: sessionId, cols, rows });
const signalArgs = v.object({ id: sessionId, signal: v.oneOf(SIGNALS) });
const shutdownArgs = v.object({ endSessions: v.boolean() });
const emptyArgs = v.object({});

export const requestArgSchemas = {
  create: createArgs,
  attach: idArgs,
  detach: idArgs,
  resize: resizeArgs,
  signal: signalArgs,
  kill: idArgs,
  clear: idArgs,
  info: idArgs,
  list: v.object({ after: v.optional(sessionId) }),
  subscribe: emptyArgs,
  stats: emptyArgs,
  shutdown: shutdownArgs,
} as const;
export type RequestOp = keyof typeof requestArgSchemas;
export type RequestArgs<Op extends RequestOp> = v.Infer<(typeof requestArgSchemas)[Op]>;

export const requestEnvelopeSchema = v.object({
  t: v.literal('req'),
  rid: v.number({ int: true, min: 0 }),
  op: v.oneOf(Object.keys(requestArgSchemas) as RequestOp[]),
  args: v.unknown(),
});

export const ackSchema = v.object({
  t: v.literal('ack'),
  id: sessionId,
  bytes: v.number({ int: true, min: 0, max: Number.MAX_SAFE_INTEGER }),
});

export type SessionStatus = 'running' | 'exited';

export interface SessionInfo {
  readonly id: string;
  readonly pid: number | null;
  readonly file: string;
  readonly cols: number;
  readonly rows: number;
  /** From OSC 7 when shell integration is active, else looked up from the process. */
  readonly cwd: string | null;
  /** Name of the foreground process of the terminal (e.g. "zsh", "vim", "claude"). */
  readonly foreground: string | null;
  /** Title set by the program via OSC 0/2, empty when none. */
  readonly title: string;
  readonly status: SessionStatus;
  readonly exitCode: number | null;
  readonly exitSignal: number | null;
  /** Exit status of the last command reported by OSC 133;D, when available. */
  readonly lastCommandExit: number | null;
  /** True when the session was recreated from an on-disk snapshot after a reboot. */
  readonly restored: boolean;
  readonly createdAt: number;
}

export interface AttachResult {
  readonly info: SessionInfo;
  readonly snapshot: string;
  readonly cols: number;
  readonly rows: number;
}

/** The attach response on the wire: the snapshot itself came before it in snapshot frames. */
export interface AttachReply {
  readonly info: SessionInfo;
  readonly cols: number;
  readonly rows: number;
  /** Total size of the snapshot frames of this request (UTF-8 bytes). */
  readonly snapshotBytes: number;
}

export interface DaemonStats {
  readonly pid: number;
  readonly protocol: number;
  readonly rss: number;
  readonly heapUsed: number;
  readonly sessions: number;
  readonly clients: number;
  readonly pausedSessions: number;
}

export interface RequestResults {
  create: SessionInfo;
  attach: AttachResult;
  detach: null;
  resize: null;
  signal: null;
  kill: null;
  clear: null;
  info: SessionInfo;
  list: SessionInfo[];
  subscribe: null;
  stats: DaemonStats;
  shutdown: null;
}

/** What the daemon sends as `result` (the client turns an AttachReply into an AttachResult). */
export type WireResults = Omit<RequestResults, 'attach'> & { attach: AttachReply };

export const ERROR_CODES = [
  'bad-request',
  'not-found',
  'exists',
  'not-running',
  'spawn-failed',
  'protocol',
  /** The daemon is shutting down and creates no more sessions. */
  'stopping',
  /** Too many sessions. */
  'limit',
  'internal',
] as const;
export type DaemonErrorCode = (typeof ERROR_CODES)[number];

/**
 * Which build a daemon runs: the id the app computed when it started it (app version, a hash of
 * the daemon bundle, the runtime's path), and the files it runs from. An app that finds a daemon
 * of another id, or one whose files are gone (an updated or moved app), offers to restart it.
 */
export interface DaemonBuild {
  readonly id: string;
  /** The daemon bundle (script) it was started with. */
  readonly script: string;
  /** Its runtime (bundled Node, or Electron in node mode during development). */
  readonly execPath: string;
}

export type ServerMessage =
  | {
      readonly t: 'welcome';
      readonly protocol: number;
      readonly pid: number;
      readonly version: string;
      /** What the daemon was started from (absent: a daemon from before build identities). */
      readonly build?: DaemonBuild;
    }
  | {
      readonly t: 'reject';
      readonly reason: 'protocol-mismatch' | 'bad-hello';
      readonly protocol: number;
      /** Lets a client of another version stop this daemon ("restart the session service"). */
      readonly pid: number;
    }
  | { readonly t: 'res'; readonly rid: number; readonly ok: true; readonly result: unknown }
  | {
      readonly t: 'res';
      readonly rid: number;
      readonly ok: false;
      readonly error: { readonly code: DaemonErrorCode; readonly message: string };
    }
  | { readonly t: 'ev'; readonly ev: DaemonEvent };

export type DaemonEvent =
  | { readonly type: 'info'; readonly info: SessionInfo }
  | {
      readonly type: 'exit';
      readonly id: string;
      readonly exitCode: number | null;
      readonly exitSignal: number | null;
    }
  | { readonly type: 'activity'; readonly id: string }
  | { readonly type: 'bell'; readonly id: string }
  /** Program status / notification escape sequence or shell command mark (see agents/signals). */
  | { readonly type: 'signal'; readonly id: string; readonly signal: TerminalSignal }
  | { readonly type: 'removed'; readonly id: string };
