import type { AttachResult, SessionInfo } from '../../protocol/messages';
import * as v from '../../schema';
import { defineService, event, invoke, send } from '../define';

const sessionId = v.id();
const cols = v.number({ int: true, min: 2, max: 2000 });
const rows = v.number({ int: true, min: 1, max: 1000 });

export const openSessionArgs = v.object({
  id: sessionId,
  workspaceId: v.id(),
  cwd: v.canonicalPath(),
  cols,
  rows,
});
export type OpenSessionArgs = v.Infer<typeof openSessionArgs>;

export interface OpenSessionResult {
  readonly attach: AttachResult;
  /** existing: re-attached to a live session; restored: recreated from a snapshot; created: new. */
  readonly origin: 'existing' | 'restored' | 'created';
  /**
   * Characters main held for this session while its connection was lost and did not send,
   * because the process they were typed for is gone (the session started anew).
   */
  readonly droppedInput?: number;
}

/** A session no layout shows, as main found it. */
export interface OrphanSession extends SessionInfo {
  /** An SSH terminal. */
  readonly remote: boolean;
  /**
   * Its host and the remote folder it started in, when main started it (sessions started by an
   * older version have none: they can be shown and closed, never restarted).
   */
  readonly ssh?: { readonly host: string; readonly root: string };
}

export interface ServiceProblem {
  /** unavailable: cannot connect/start; lost: an established connection dropped; mismatch: other version. */
  readonly kind: 'unavailable' | 'lost' | 'mismatch';
  readonly message: string;
  /** Error code of a reason the app explains in its own words (`errors.codes`), if known. */
  readonly code?: string;
}

export const sessionsService = defineService(
  'sessions',
  {
    /** Attach to the session, recreating it from its snapshot or creating it when needed. */
    open: invoke(openSessionArgs).returns<OpenSessionResult>(),
    /** Ends the process and starts a fresh shell under the same id. */
    restart: invoke(openSessionArgs).returns<OpenSessionResult>(),
    kill: invoke(sessionId).returns<null>(),
    clear: invoke(sessionId).returns<null>(),
    info: invoke(sessionId).returns<SessionInfo>(),
    /**
     * Daemon sessions not in the list (no layout shows them, e.g. after a crash or when the
     * layout could not be loaded). Nothing is ended: the renderer shows them to the user.
     */
    orphans: invoke(v.array(sessionId, { max: 1_000_000 })).returns<OrphanSession[]>(),
    write: send(sessionId, v.string({ max: 8 * 1024 * 1024 }), v.oneOf(['utf8', 'binary'])),
    ack: send(sessionId, v.number({ int: true, min: 0, max: 1 << 30 })),
    resize: send(sessionId, cols, rows),
  },
  {
    data: event<[id: string, data: Uint8Array]>(),
    info: event<[info: SessionInfo]>(),
    exit: event<[id: string, exitCode: number | null, exitSignal: number | null]>(),
    activity: event<[id: string]>(),
    bell: event<[id: string]>(),
    problem: event<[problem: ServiceProblem]>(),
  },
);
