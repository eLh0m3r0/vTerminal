/**
 * One ControlMaster per destination and its state machine (see @shared/ssh/connection).
 *
 * Event driven, no polling: the master's socket appearing/disappearing in the private control
 * directory (fs.watch), terminal output and exits, and explicit requests trigger an
 * `ssh -O check`. Masters are created by the first terminal (prompts then appear in the pane)
 * or, when no interaction is needed, by a background `BatchMode` attempt.
 */
import { watch, type FSWatcher } from 'node:fs';
import { HostError } from '@shared/host/types';
import {
  classifySshError,
  isInteractiveProblem,
  sshMessage,
  type ConnectionStatus,
} from '@shared/ssh/connection';
import { formatTarget, parseTarget } from '@shared/ssh/target';
import type { Logger } from '../../log';
import { backgroundMasterArgv, controlArgv, type SshInvocation } from './argv';
import { controlSocketPath } from './controlDir';
import { decodeText, runSsh, type SshRunner } from './process';

export interface SshConnectionsOptions {
  readonly controlDir: string;
  /** `-F` for every invocation (VTERM_SSH_CONFIG), null = ssh's defaults. */
  readonly configFile: string | null;
  readonly env: () => Readonly<Record<string, string>>;
  readonly logger: Logger;
  readonly onStatus: (status: ConnectionStatus) => void;
  readonly run?: SshRunner;
}

interface TrackedSession {
  sawOutput: boolean;
}

interface Entry {
  readonly target: string;
  readonly invocation: SshInvocation;
  status: ConnectionStatus;
  readonly sessions: Map<string, TrackedSession>;
  /** A background master attempt is running. */
  attempting: boolean;
  /** The user asked to disconnect; a vanishing master is not "lost". */
  expectingExit: boolean;
  /** Bumped by every disconnect: a check probed before it must not report "connected". */
  epoch: number;
  checking: Promise<boolean> | null;
  checkAgain: boolean;
}

const RECHECK_DEBOUNCE_MS = 50;

export class SshConnections {
  private readonly entries = new Map<string, Entry>();
  private readonly sessionTargets = new Map<string, string>();
  private watcher: FSWatcher | null = null;
  private recheckTimer: NodeJS.Timeout | null = null;
  private readonly run: SshRunner;

  constructor(private readonly options: SshConnectionsOptions) {
    this.run = options.run ?? runSsh;
  }

  /** Validated, canonical invocation data for a destination (throws `invalid-argument`). */
  invocation(target: string): SshInvocation {
    return this.entry(target).invocation;
  }

  private entry(target: string): Entry {
    const existing = this.entries.get(target);
    if (existing) return existing;
    const parsed = parseTarget(target);
    if (!parsed.ok || formatTarget(parsed.target) !== target)
      throw new HostError('invalid-argument', `invalid SSH destination: ${target}`);
    const entry: Entry = {
      target,
      invocation: {
        target: parsed.target,
        configFile: this.options.configFile,
        controlPath: controlSocketPath(this.options.controlDir, target, this.options.configFile),
      },
      status: { target, state: 'disconnected' },
      sessions: new Map(),
      attempting: false,
      expectingExit: false,
      epoch: 0,
      checking: null,
      checkAgain: false,
    };
    this.entries.set(target, entry);
    return entry;
  }

  status(target: string): ConnectionStatus {
    return this.entry(target).status;
  }

  statuses(): ConnectionStatus[] {
    return [...this.entries.values()].map((entry) => entry.status);
  }

  private setStatus(entry: Entry, status: Omit<ConnectionStatus, 'target'>): void {
    const next: ConnectionStatus = { target: entry.target, ...status };
    const previous = entry.status;
    if (
      previous.state === next.state &&
      previous.problem === next.problem &&
      previous.message === next.message
    )
      return;
    entry.status = next;
    this.options.logger.info('ssh connection state', {
      target: entry.target,
      state: next.state,
      ...(next.problem ? { problem: next.problem } : {}),
    });
    this.options.onStatus(next);
  }

  private runControl(
    entry: Entry,
    command: 'check' | 'exit',
  ): Promise<{ ok: boolean; stderr: string }> {
    return this.run(controlArgv(entry.invocation, command), {
      env: this.options.env(),
      cwd: this.options.controlDir,
      timeoutMs: 10_000,
    }).then(
      (result) => ({ ok: result.exitCode === 0, stderr: decodeText(result.stderr) }),
      (error: unknown) => ({
        ok: false,
        stderr: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  /** Checks whether the master is up and updates the state. Concurrent calls share one check. */
  check(target: string): Promise<boolean> {
    const entry = this.entry(target);
    if (entry.checking) {
      entry.checkAgain = true;
      return entry.checking;
    }
    // A request arriving during a check (e.g. the socket just appeared) runs one more check.
    const again = (): boolean => entry.checkAgain;
    entry.checking = (async () => {
      let up: boolean;
      let epoch: number;
      do {
        entry.checkAgain = false;
        epoch = entry.epoch;
        up = (await this.runControl(entry, 'check')).ok;
        // A disconnect while probing makes the answer stale (the master may be gone by now).
      } while (again() || epoch !== entry.epoch);
      this.evaluate(entry, up);
      return up;
    })().finally(() => {
      entry.checking = null;
    });
    return entry.checking;
  }

  private evaluate(entry: Entry, masterUp: boolean): void {
    const current = entry.status;
    if (masterUp) {
      entry.expectingExit = false;
      // From now on the host's terminals are ordinary clients of the master.
      entry.sessions.clear();
      this.setStatus(entry, { state: 'connected' });
      return;
    }
    if (current.state === 'connected' && !entry.expectingExit) {
      this.setStatus(entry, { state: 'lost' });
      return;
    }
    if (entry.attempting) {
      this.setStatus(entry, { state: 'connecting' });
      return;
    }
    if (entry.sessions.size > 0) {
      const prompting = [...entry.sessions.values()].some((session) => session.sawOutput);
      this.setStatus(entry, { state: prompting ? 'needs-auth' : 'connecting' });
      return;
    }
    // Keep a known failure (lost / problem) visible; otherwise plainly disconnected.
    if (current.state === 'lost' || current.problem !== undefined) return;
    this.setStatus(entry, { state: 'disconnected' });
  }

  /** Ensures the master is up for helper invocations (exec, SFTP); rejects `unavailable`. */
  async requireMaster(target: string): Promise<SshInvocation> {
    const entry = this.entry(target);
    if (entry.status.state !== 'connected' && !(await this.check(target)))
      throw new HostError('unavailable', `not connected to ${target}`);
    return entry.invocation;
  }

  /**
   * Connects without any prompt (agent / unencrypted keys). When the host needs interaction or
   * is unreachable, the state carries ssh's message and the UI offers a terminal sign-in.
   */
  async connect(target: string): Promise<ConnectionStatus> {
    const entry = this.entry(target);
    if (await this.check(target)) return entry.status;
    if (entry.attempting) return entry.status;
    entry.attempting = true;
    entry.expectingExit = false;
    this.setStatus(entry, { state: 'connecting' });
    let stderr: string;
    let ok = false;
    try {
      const result = await this.run(backgroundMasterArgv(entry.invocation), {
        env: this.options.env(),
        cwd: this.options.controlDir,
        timeoutMs: 30_000,
      });
      ok = result.exitCode === 0;
      stderr = decodeText(result.stderr);
    } catch (error) {
      stderr = error instanceof Error ? error.message : String(error);
    } finally {
      entry.attempting = false;
    }
    if (ok && (await this.check(target))) return entry.status;
    if (await this.check(target)) return entry.status; // a terminal won the race
    const problem = classifySshError(stderr);
    const message = sshMessage(stderr);
    this.setStatus(entry, {
      state: isInteractiveProblem(problem) ? 'needs-auth' : 'disconnected',
      problem,
      ...(message !== '' ? { message } : {}),
    });
    return entry.status;
  }

  /** Ends the master (`ssh -O exit`); running terminals of the host end with it. */
  async disconnect(target: string): Promise<void> {
    const entry = this.entries.get(target);
    if (!entry) return;
    entry.expectingExit = true;
    entry.epoch += 1;
    await this.runControl(entry, 'exit');
    this.setStatus(entry, { state: 'disconnected' });
  }

  async disconnectAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((target) => this.disconnect(target)));
  }

  /** Forgets a destination no workspace uses any more (after disconnecting it). */
  forget(target: string): void {
    this.entries.delete(target);
    for (const [session, owner] of this.sessionTargets)
      if (owner === target) this.sessionTargets.delete(session);
  }

  // --- terminal sessions (they may create the master and prompt) ---------------------------

  sessionStarted(target: string, sessionId: string): void {
    const entry = this.entry(target);
    this.sessionTargets.set(sessionId, target);
    entry.sessions.set(sessionId, { sawOutput: false });
    if (entry.status.state !== 'connected') {
      entry.expectingExit = false;
      this.setStatus(entry, { state: 'connecting' });
    }
  }

  /** Output from a terminal: before the master is up that is ssh asking for something. */
  sessionActivity(sessionId: string): void {
    const target = this.sessionTargets.get(sessionId);
    const entry = target !== undefined ? this.entries.get(target) : undefined;
    const session = entry?.sessions.get(sessionId);
    if (!entry || !session || entry.status.state === 'connected') return;
    if (!session.sawOutput) {
      session.sawOutput = true;
      void this.check(entry.target);
    }
  }

  sessionExited(sessionId: string): void {
    const target = this.sessionTargets.get(sessionId);
    this.sessionTargets.delete(sessionId);
    if (target !== undefined) this.entries.get(target)?.sessions.delete(sessionId);
    // Any exit may mean a master died (its clients end with it).
    this.scheduleRecheck();
  }

  // --- watching the control directory ------------------------------------------------------

  startWatching(): void {
    if (this.watcher) return;
    try {
      this.watcher = watch(this.options.controlDir, () => {
        this.scheduleRecheck();
      });
      this.watcher.on('error', (error) => {
        this.options.logger.warn('ssh control directory watcher failed', error);
      });
    } catch (error) {
      this.options.logger.warn('cannot watch the ssh control directory', error);
    }
  }

  private scheduleRecheck(): void {
    if (this.recheckTimer) return;
    this.recheckTimer = setTimeout(() => {
      this.recheckTimer = null;
      for (const target of this.entries.keys()) void this.check(target);
    }, RECHECK_DEBOUNCE_MS);
  }

  dispose(): void {
    this.watcher?.close();
    this.watcher = null;
    if (this.recheckTimer) clearTimeout(this.recheckTimer);
    this.recheckTimer = null;
  }
}
