import { readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { WebContents } from 'electron';
import type { Host } from '@shared/host/types';
import type {
  OpenSessionArgs,
  OpenSessionResult,
  ServiceProblem,
} from '@shared/ipc/services/sessions';
import type { TerminalSignal } from '@shared/agents/signals';
import type { CreateArgs, DaemonEvent, SessionInfo } from '@shared/protocol/messages';
import { DaemonClient, DaemonRequestError, ProtocolMismatchError } from '../../../daemon/client';
import { DaemonStartError, type EnsureDaemonResult } from '../../../daemon/launch';
import { readSnapshotHeader } from '../../../daemon/snapshots';
import type { Notice } from '@shared/ipc/services/app';
import type { Logger } from '../../log';
import { staleDaemon, type StaleReason } from './daemonBuild';
import { IpcError } from '../../ipc/register';
import type { TerminalLauncher } from '../hosts/localHost';

export interface SessionEvents {
  data(contents: WebContents, id: string, data: Uint8Array): void;
  info(info: SessionInfo): void;
  exit(id: string, exitCode: number | null, exitSignal: number | null): void;
  activity(id: string): void;
  bell(id: string): void;
  /** Program status / notification sequence or shell command mark parsed by the daemon. */
  signal?(id: string, signal: TerminalSignal): void;
  problem(problem: ServiceProblem): void;
}

export interface SessionServiceOptions {
  /** Connects to the daemon, starting it when none runs. */
  readonly ensureDaemon: () => Promise<EnsureDaemonResult>;
  /** Connects to the daemon only if one is running (null otherwise); never starts one. */
  readonly connectDaemon: () => Promise<DaemonClient | null>;
  readonly socketPath: string;
  readonly sessionsDir: string;
  readonly logger: Logger;
  readonly events: SessionEvents;
  readonly hostFor: (workspaceId: string) => Host;
  readonly scrollback: () => number;
  /** Localised "session restored" divider for a snapshot saved at the given time. */
  readonly restoreBanner: (savedAt: Date) => string;
  /**
   * Asks the user whether to restart the running daemon: it speaks another protocol, is another
   * build than this app's, or its files are gone (the app was updated or moved).
   */
  readonly confirmServiceRestart: (reason: 'protocol' | StaleReason) => Promise<boolean>;
  /**
   * How long a daemon of another version gets to end after SIGTERM (it writes the snapshots of
   * all its sessions first, which can take a while). Default 30 s.
   */
  readonly foreignStopWaitMs?: number;
  /** The build id of the daemon this app starts (see daemonBuild.ts); unset: not checked. */
  readonly expectedBuild?: () => string;
  /** Shows a notice (e.g. a terminal whose snapshot could not be restored). */
  readonly notify: (notice: Omit<Notice, 'id'>) => void;
  /**
   * Throws when the terminal must not get a new process (a recovered SSH session: neither its
   * host nor its folder is known, and a local shell in its place would pose as it).
   */
  readonly assertStartable: (args: OpenSessionArgs) => void;
}

/** How long a daemon of another version gets to end after SIGTERM (see foreignStopWaitMs). */
const FOREIGN_STOP_WAIT_MS = 30_000;

/** Input held per session while its connection is lost (see `heldInput`). */
export const MAX_HELD_INPUT = 1024 * 1024;

interface ProcessIdentity {
  readonly pid: number | null;
  readonly createdAt: number;
}

const isNotFound = (error: unknown): boolean =>
  error instanceof DaemonRequestError && error.code === 'not-found';
const isExists = (error: unknown): boolean =>
  error instanceof DaemonRequestError && error.code === 'exists';

/** Snapshot files are named after session ids (see the daemon's snapshot store). */
const SNAPSHOT_FILE = /^[A-Za-z0-9_-]{1,64}\.json$/;
/** Everything a session leaves in the sessions folder: `<id>.json`, `.json.bad`, write temps. */
const SNAPSHOT_LEFTOVER = /^[A-Za-z0-9_-]{1,64}\.json(?:\.bad|\.\d+\.[0-9a-f]{8}\.tmp)?$/;

/**
 * Main-process side of terminal sessions: one multiplexed connection to vtermd, forwarding of
 * PTY output to the webContents that attached a session (coalesced per event-loop turn) and of
 * flow-control acks back to the daemon. The renderer acks only what xterm.js has processed, so
 * back-pressure reaches the PTY end to end.
 */
export class SessionService implements TerminalLauncher {
  private client: DaemonClient | null = null;
  private connecting: Promise<DaemonClient> | null = null;
  /** A connection attempt that must not start a daemon (see existingConnection). */
  private probing: Promise<DaemonClient | null> | null = null;
  private readonly consumers = new Map<string, WebContents>();
  private readonly outbox = new Map<string, Uint8Array[]>();
  /**
   * Input for sessions whose connection was lost, sent before the window learnt of it: held and
   * sent when the window attaches again (before the window's own held input) — only if it is
   * still the same process; a session started anew never gets it (it may be a password typed at
   * the old `sudo`). Bounded per session.
   */
  private readonly heldInput = new Map<
    string,
    { chunks: Buffer[]; bytes: number; process: ProcessIdentity | undefined }
  >();
  /** The process each attached session had when it was attached (pid and start time). */
  private readonly attachedProcess = new Map<string, ProcessIdentity>();
  private flushScheduled = false;
  private shuttingDown = false;
  /** The user chose "Not Now" for a daemon of another build: not asked again this launch. */
  private keepStaleDaemon = false;

  constructor(private readonly options: SessionServiceOptions) {}

  /** Connects (starting the daemon when needed). Concurrent callers share one attempt. */
  connection(): Promise<DaemonClient> {
    if (this.client && !this.client.closed) return Promise.resolve(this.client);
    this.connecting ??= this.connectAfterProbe().finally(() => {
      this.connecting = null;
    });
    return this.connecting;
  }

  /** Never two connections: a probe in flight is awaited and its connection reused. */
  private async connectAfterProbe(): Promise<DaemonClient> {
    const probed = await this.probing?.catch(() => null);
    if (probed && !probed.closed) return probed;
    return this.connect();
  }

  /**
   * The connection if a daemon is running; never starts one (ending sessions or killing one must
   * not spawn a daemon just to shut it down). A daemon of another version counts as not running.
   */
  existingConnection(): Promise<DaemonClient | null> {
    if (this.client && !this.client.closed) return Promise.resolve(this.client);
    // Somebody is already connecting (and may start the daemon): share that attempt.
    if (this.connecting) return this.connecting;
    this.probing ??= this.probe().finally(() => {
      this.probing = null;
    });
    return this.probing;
  }

  private async probe(): Promise<DaemonClient | null> {
    let client: DaemonClient | null;
    try {
      client = await this.options.connectDaemon();
    } catch (error) {
      if (!(error instanceof ProtocolMismatchError)) throw error;
      this.options.logger.warn('the running session service is of another version', error);
      return null;
    }
    return client ? this.adopt({ client, started: false }) : null;
  }

  private async connect(): Promise<DaemonClient> {
    let result: EnsureDaemonResult;
    try {
      result = await this.options.ensureDaemon();
    } catch (error) {
      if (error instanceof ProtocolMismatchError) {
        this.options.events.problem({ kind: 'mismatch', message: error.message });
        if (await this.options.confirmServiceRestart('protocol')) {
          await this.restartForeignDaemon(error.daemonPid);
          result = await this.options.ensureDaemon();
        } else {
          throw new IpcError('service-mismatch', error.message);
        }
      } else {
        const message = error instanceof Error ? error.message : String(error);
        // A reason the daemon named (an unusable native addon) is shown in the app's words.
        const code = error instanceof DaemonStartError ? error.code : undefined;
        this.options.logger.error('session service unavailable', error);
        this.options.events.problem({ kind: 'unavailable', message, ...(code ? { code } : {}) });
        throw new IpcError(code ?? 'service-unavailable', message);
      }
    }
    return this.adopt(await this.replaceStale(result));
  }

  /**
   * A running daemon of another build, or one whose files are gone, is offered for a restart
   * (its sessions come back from their snapshots in new shells); "Not Now" keeps it for this
   * launch. Never restarted without asking.
   */
  private async replaceStale(result: EnsureDaemonResult): Promise<EnsureDaemonResult> {
    const expected = this.options.expectedBuild?.();
    if (result.started || expected === undefined || this.keepStaleDaemon) return result;
    const reason = staleDaemon(result.client.daemonBuild, expected);
    if (!reason) return result;
    this.options.logger.warn('the running session service is not this build', {
      reason,
      build: result.client.daemonBuild,
    });
    if (!(await this.options.confirmServiceRestart(reason))) {
      this.keepStaleDaemon = true;
      return result;
    }
    const pid = result.client.daemonPid;
    result.client.close();
    await this.restartForeignDaemon(pid);
    return this.options.ensureDaemon();
  }

  private async adopt({ client, started }: EnsureDaemonResult): Promise<DaemonClient> {
    this.options.logger.info('connected to session service', { pid: client.daemonPid, started });
    client.onData((id, data) => {
      this.forward(id, data);
    });
    client.onEvent((event) => {
      this.handleEvent(event);
    });
    client.onClose((error) => {
      if (this.client === client) this.client = null;
      if (error && !this.shuttingDown) {
        for (const id of this.consumers.keys()) {
          if (!this.heldInput.has(id)) {
            this.heldInput.set(id, { chunks: [], bytes: 0, process: this.attachedProcess.get(id) });
          }
        }
      }
      this.consumers.clear();
      this.outbox.clear();
      if (error && !this.shuttingDown) {
        this.options.logger.error('session service connection lost', error);
        this.options.events.problem({ kind: 'lost', message: error.message });
      }
    });
    await client.request('subscribe', {});
    this.client = client;
    return client;
  }

  /**
   * The restart the user agreed to: says that it is under way (the old service may take a while
   * to write its snapshots) and, when the old service does not end, ends in a clear error — a
   * later attempt asks again and tries again.
   */
  private async restartForeignDaemon(pid: number): Promise<void> {
    this.options.notify({ level: 'info', key: 'notices.serviceRestarting' });
    try {
      await this.stopForeignDaemon(pid);
    } catch (error) {
      this.options.notify({ level: 'error', key: 'notices.serviceRestartFailed' });
      throw error;
    }
  }

  /**
   * SIGTERM a daemon of another version or build and wait until it is gone. With `force` (End
   * All: everything is to end anyway) one that does not end in time is killed, so that the
   * snapshots removed afterwards cannot come back from it.
   */
  private async stopForeignDaemon(pid: number, force = false): Promise<void> {
    if (pid > 0) {
      try {
        process.kill(pid, 'SIGTERM');
      } catch (error) {
        this.options.logger.warn('could not signal the old session service', error);
      }
    }
    // A daemon stops listening first and then writes its snapshots, which the new one may
    // restore from: wait for the process itself to end, not only for its socket.
    const exited = (): boolean => {
      if (pid <= 0) return true;
      try {
        process.kill(pid, 0);
        return false;
      } catch {
        return true;
      }
    };
    const gone = async (): Promise<boolean> => {
      let listening = true;
      try {
        const probe = await DaemonClient.connect(this.options.socketPath, { timeoutMs: 500 });
        probe.close();
      } catch (error) {
        listening = error instanceof ProtocolMismatchError;
      }
      return !listening && exited();
    };
    const wait = async (ms: number): Promise<boolean> => {
      const deadline = performance.now() + ms;
      while (performance.now() < deadline) {
        if (await gone()) return true;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return gone();
    };
    if (await wait(this.options.foreignStopWaitMs ?? FOREIGN_STOP_WAIT_MS)) return;
    if (force && pid > 0) {
      this.options.logger.warn('the old session service did not end; killing it', { pid });
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // gone meanwhile
      }
      if (await wait(5000)) return;
    }
    throw new IpcError('service-mismatch', 'the old session service did not stop');
  }

  private handleEvent(event: DaemonEvent): void {
    const { events } = this.options;
    switch (event.type) {
      case 'info':
        events.info(event.info);
        break;
      case 'exit':
        events.exit(event.id, event.exitCode, event.exitSignal);
        break;
      case 'activity':
        events.activity(event.id);
        break;
      case 'bell':
        events.bell(event.id);
        break;
      case 'signal':
        events.signal?.(event.id, event.signal);
        break;
      case 'removed':
        this.consumers.delete(event.id);
        break;
    }
  }

  private forward(id: string, data: Uint8Array): void {
    if (!this.consumers.has(id)) return;
    const queued = this.outbox.get(id);
    if (queued) queued.push(data);
    else this.outbox.set(id, [data]);
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    setImmediate(() => {
      this.flushScheduled = false;
      this.flushOutbox();
    });
  }

  private flushOutbox(): void {
    for (const [id, chunks] of this.outbox) {
      const contents = this.consumers.get(id);
      if (!contents || contents.isDestroyed()) continue;
      const data = chunks.length === 1 ? (chunks[0] as Uint8Array) : Buffer.concat(chunks);
      this.options.events.data(contents, id, data);
    }
    this.outbox.clear();
  }

  // --- TerminalLauncher (used by hosts) ---

  async create(args: CreateArgs): Promise<SessionInfo> {
    const client = await this.connection();
    return client.request('create', args);
  }

  // --- IPC implementation ---

  private snapshotFile(id: string): string {
    return join(this.options.sessionsDir, `${id}.json`);
  }

  async open(args: OpenSessionArgs, contents: WebContents): Promise<OpenSessionResult> {
    const client = await this.connection();
    let started: { restoreRequested: boolean } | null = null;
    try {
      await client.request('info', { id: args.id });
    } catch (error) {
      if (!isNotFound(error)) throw error;
      try {
        started = await this.start(args);
      } catch (startError) {
        // Created meanwhile (a second window load, a restore still running): attach to it.
        if (!isExists(startError)) throw startError;
      }
    }
    const attach = await this.attachTo(client, args.id, contents);
    const origin = !started ? 'existing' : attach.info.restored ? 'restored' : 'created';
    const droppedInput = this.sendHeldInput(client, args.id, origin, attach.info);
    // "Restored" only when the daemon actually loaded a snapshot (a corrupt one is set aside).
    if (started?.restoreRequested && !attach.info.restored) {
      this.options.logger.warn('a terminal snapshot could not be restored', { id: args.id });
      this.options.notify({ level: 'warning', key: 'notices.restoreFailed' });
    }
    return { attach, origin, ...(droppedInput > 0 ? { droppedInput } : {}) };
  }

  /**
   * Attaches `contents` to a session. A failed attach is undone on the daemon too: an attachment
   * left behind there would buffer output for nobody and keep the session paused.
   */
  private async attachTo(
    client: DaemonClient,
    id: string,
    contents: WebContents,
  ): Promise<OpenSessionResult['attach']> {
    this.consumers.set(id, contents);
    try {
      const attach = await client.request('attach', { id });
      this.attachedProcess.set(id, { pid: attach.info.pid, createdAt: attach.info.createdAt });
      return attach;
    } catch (error) {
      this.consumers.delete(id);
      this.outbox.delete(id);
      if (!client.closed) {
        client.request('detach', { id }).catch((detachError: unknown) => {
          this.options.logger.warn('detach after a failed attach failed', detachError);
        });
      }
      throw error;
    }
  }

  private async start(
    args: OpenSessionArgs,
    allowRestore = true,
  ): Promise<{ restoreRequested: boolean }> {
    this.options.assertStartable(args);
    const host = this.options.hostFor(args.workspaceId);
    const restore = allowRestore ? this.restoreRequest(args.id) : {};
    // A saved command runs only in a session it starts afresh: a session coming back from its
    // snapshot (after a reboot) gets the plain shell, never the command again.
    const run = restore.restoreBanner === undefined ? args.run : undefined;
    await host.spawnTerminal({
      sessionId: args.id,
      cwd: args.cwd,
      cols: args.cols,
      rows: args.rows,
      scrollback: this.options.scrollback(),
      ...restore,
      ...(run !== undefined ? { run } : {}),
    });
    return { restoreRequested: restore.restoreBanner !== undefined };
  }

  /** Asks the daemon to restore from the session's snapshot when one is on disk. */
  private restoreRequest(id: string): { restoreBanner?: string } {
    let savedAt: Date;
    try {
      savedAt = statSync(this.snapshotFile(id)).mtime;
    } catch {
      return {};
    }
    return { restoreBanner: this.options.restoreBanner(savedAt) };
  }

  async restart(args: OpenSessionArgs, contents: WebContents): Promise<OpenSessionResult> {
    this.options.assertStartable(args);
    await this.kill(args.id);
    const client = await this.connection();
    await this.start(args, false);
    const attach = await this.attachTo(client, args.id, contents);
    return { attach, origin: 'created' };
  }

  /** Sends input held over a lost connection to the same process; returns characters dropped. */
  private sendHeldInput(
    client: DaemonClient,
    id: string,
    origin: OpenSessionResult['origin'],
    info: SessionInfo,
  ): number {
    const held = this.heldInput.get(id);
    this.heldInput.delete(id);
    if (!held || held.chunks.length === 0) return 0;
    const same =
      origin === 'existing' &&
      held.process !== undefined &&
      held.process.pid === info.pid &&
      held.process.createdAt === info.createdAt;
    if (same) {
      for (const chunk of held.chunks) client.write(id, chunk);
      return 0;
    }
    this.options.logger.warn('input typed for a session that started anew was not sent', { id });
    return [...Buffer.concat(held.chunks).toString('utf8')].length;
  }

  async kill(id: string): Promise<null> {
    this.consumers.delete(id);
    this.outbox.delete(id);
    this.heldInput.delete(id);
    this.attachedProcess.delete(id);
    const client = await this.existingConnection();
    if (!client) {
      // No daemon: only the snapshot is left, which would bring the terminal back after a reboot.
      this.removeSnapshot(id);
      return null;
    }
    try {
      await client.request('kill', { id });
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
    return null;
  }

  /** The session's snapshot and one set aside as unusable (`.bad`). */
  private removeSnapshot(id: string): void {
    for (const file of [this.snapshotFile(id), `${this.snapshotFile(id)}.bad`]) {
      try {
        rmSync(file, { force: true });
      } catch (error) {
        this.options.logger.warn('could not remove a session snapshot', {
          id,
          error: String(error),
        });
      }
    }
  }

  async clear(id: string): Promise<null> {
    const client = await this.connection();
    await client.request('clear', { id });
    return null;
  }

  async info(id: string): Promise<SessionInfo> {
    const client = await this.connection();
    return client.request('info', { id });
  }

  /**
   * Sessions that no layout references (e.g. the layout could not be loaded, or a crash came
   * before it was saved). They are reported, never ended: only the user ends sessions.
   *
   * Running daemon sessions, and snapshots on disk of sessions that ended with a reboot: these
   * come with `pid: null`, `status: 'exited'` and `restored: true`; opening one recreates it
   * from its snapshot like any terminal after a reboot.
   */
  async orphans(keep: readonly string[]): Promise<SessionInfo[]> {
    const client = await this.existingConnection();
    const wanted = new Set(keep);
    const running = client ? await client.listAll() : [];
    const orphans = running.filter((session) => !wanted.has(session.id));
    const known = new Set(running.map((session) => session.id));
    for (const id of this.snapshotIds()) {
      if (wanted.has(id) || known.has(id)) continue;
      const header = await readSnapshotHeader(this.snapshotFile(id));
      if (!header || header.id !== id) continue;
      orphans.push({
        id,
        pid: null,
        file: header.file,
        cols: header.cols,
        rows: header.rows,
        cwd: header.cwd,
        foreground: null,
        title: header.title,
        status: 'exited',
        exitCode: null,
        exitSignal: null,
        lastCommandExit: null,
        restored: true,
        createdAt: header.savedAt,
      });
    }
    if (orphans.length > 0) {
      this.options.logger.info('found sessions that no layout shows', {
        ids: orphans.map((o) => o.id),
      });
    }
    return orphans;
  }

  /** Ids of the snapshot files on disk. */
  private snapshotIds(): string[] {
    let names: string[];
    try {
      names = readdirSync(this.options.sessionsDir);
    } catch {
      return [];
    }
    return names.filter((name) => SNAPSHOT_FILE.test(name)).map((name) => name.slice(0, -5));
  }

  write(id: string, text: string, encoding: 'utf8' | 'binary'): void {
    const data = Buffer.from(text, encoding === 'binary' ? 'latin1' : 'utf8');
    const held = this.heldInput.get(id);
    if (held) {
      if (held.bytes + data.byteLength <= MAX_HELD_INPUT) {
        held.chunks.push(data);
        held.bytes += data.byteLength;
      } else {
        this.options.logger.warn('input for a lost session over the limit dropped', { id });
      }
      return;
    }
    if (!this.consumers.has(id)) return;
    this.client?.write(id, data);
  }

  ack(id: string, bytes: number): void {
    this.client?.ack(id, bytes);
  }

  resize(id: string, cols: number, rows: number): void {
    const client = this.client;
    if (!client) return;
    client.request('resize', { id, cols, rows }).catch((error: unknown) => {
      if (!isNotFound(error)) this.options.logger.warn('resize failed', error);
    });
  }

  /** Stops forwarding to a webContents that went away so its sessions are not held paused. */
  detachContents(contents: WebContents): void {
    const client = this.client;
    for (const [id, consumer] of this.consumers) {
      if (consumer !== contents) continue;
      this.consumers.delete(id);
      this.outbox.delete(id);
      client?.request('detach', { id }).catch((error: unknown) => {
        this.options.logger.warn('detach failed', error);
      });
    }
  }

  /**
   * Ends every session and the daemon itself ("Quit and End All Sessions").
   * Without a running daemon there is nothing to end, so none is started; leftover snapshots
   * are removed so that no terminal comes back as "restored".
   */
  async endAll(): Promise<void> {
    this.shuttingDown = true;
    try {
      const client = await this.existingConnection();
      if (client) await client.request('shutdown', { endSessions: true });
      else {
        // A daemon of another version is not "none": it would bring its sessions back. It
        // cannot be asked to end them, so it is stopped (its sessions are hung up) first.
        await this.stopForeignDaemonIfAny(true);
        this.removeAllSnapshots();
      }
    } catch (error) {
      this.options.logger.warn('ending sessions failed', error);
    } finally {
      this.client?.close();
      this.client = null;
    }
  }

  private async stopForeignDaemonIfAny(force = false): Promise<void> {
    try {
      const client = await this.options.connectDaemon();
      client?.close();
    } catch (error) {
      if (error instanceof ProtocolMismatchError)
        await this.stopForeignDaemon(error.daemonPid, force);
      else throw error;
    }
  }

  private removeAllSnapshots(): void {
    let names: string[];
    try {
      names = readdirSync(this.options.sessionsDir);
    } catch {
      return;
    }
    // Snapshots, ones set aside as unusable and temporary files of writes that never finished.
    for (const name of names) {
      if (!SNAPSHOT_LEFTOVER.test(name)) continue;
      try {
        rmSync(join(this.options.sessionsDir, name), { force: true });
      } catch (error) {
        this.options.logger.warn('could not remove a session snapshot', {
          name,
          error: String(error),
        });
      }
    }
  }

  /** Leaves sessions running (default quit behaviour). */
  disconnect(): void {
    this.shuttingDown = true;
    this.client?.close();
    this.client = null;
  }
}
