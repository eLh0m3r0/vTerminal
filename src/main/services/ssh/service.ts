/**
 * SSH workspaces in the main process: the Host per workspace, the shared connection per
 * destination, and the operations behind the `ssh` IPC service (host list, connect, folder
 * picker). Destinations nobody uses any more are disconnected.
 */
import { posix } from 'node:path';
import type { Host } from '@shared/host/types';
import { HostError } from '@shared/host/types';
import { allItems } from '@shared/layout';
import type { SessionInfo } from '@shared/protocol/messages';
import type { ConnectionStatus } from '@shared/ssh/connection';
import { normalizeTarget } from '@shared/ssh/target';
import { broadRemoteRoot, type BroadRoot } from '@shared/state/broadRoots';
import type { Workspace } from '@shared/state/schema';
import type { SshHostEntry, SshHostList, RemoteFolder } from '@shared/ipc/services/ssh';
import type { Logger } from '../../log';
import type { TerminalLauncher } from '../hosts/localHost';
import { nodeConfigIo, parseSshConfig, type SshConfigLocation } from './config';
import type { SessionOrigins, SshOrigin } from '../sessions/origins';
import { SSH_BINARY } from './argv';
import { SshConnections } from './connections';
import { SshRemote } from './remote';
import { SshHost, tmuxSessionName, type SshHostMessages } from './sshHost';
import type { SwapJournal } from '../hosts/swapJournal';

export interface SshServiceOptions {
  readonly controlDir: string;
  readonly config: SshConfigLocation;
  readonly launcher: TerminalLauncher;
  /** Environment for helper ssh processes (agent socket etc., no app internals). */
  readonly helperEnv: () => Readonly<Record<string, string>>;
  /** Environment for terminal ssh processes (TERM, locale…). */
  readonly terminalEnv: () => Record<string, string>;
  readonly workspaces: () => readonly Workspace[];
  readonly messages: () => SshHostMessages;
  readonly logger: Logger;
  readonly onStatus: (status: ConnectionStatus) => void;
  /** Host, folder and tmux of every SSH session, for when its layout is lost. */
  readonly origins: SessionOrigins;
  /** Interrupted Replace swaps, repaired through each destination's next connection. */
  readonly swaps?: SwapJournal;
}

const MAX_FOLDERS = 2000;

/**
 * Where a recovered SSH session was started (host, folder, tmux), when its terminal is a
 * recovered one — wherever its tab is now. Its Restart starts it that way again, whatever the
 * settings of the workspace it sits in say.
 */
export function recoveredOrigin(
  workspaces: readonly Workspace[],
  sessionId: string,
  origins: Pick<SessionOrigins, 'get'>,
): SshOrigin | undefined {
  const recovered = workspaces.some((w) =>
    w.tabs.some((tab) =>
      allItems(tab.layout).some(
        (item) =>
          item.type === 'terminal' &&
          item.props.sessionId === sessionId &&
          item.props.recovered !== undefined,
      ),
    ),
  );
  return recovered ? origins.get(sessionId) : undefined;
}

export class SshService {
  readonly connections: SshConnections;
  private readonly remotes = new Map<string, SshRemote>();
  private readonly hosts = new Map<string, SshHost>();
  /** Sessions started with tmux (to end the remote tmux session when the pane closes). */
  private readonly tmuxSessions = new Map<string, string>();

  constructor(private readonly options: SshServiceOptions) {
    this.connections = new SshConnections({
      controlDir: options.controlDir,
      configFile: options.config.override,
      env: options.helperEnv,
      logger: options.logger,
      onStatus: options.onStatus,
    });
  }

  /** Starts watching for masters and learns the state of every SSH workspace. */
  start(): void {
    this.connections.startWatching();
    for (const target of this.targetsInUse()) void this.connections.check(target);
  }

  dispose(): void {
    this.connections.dispose();
    for (const remote of this.remotes.values()) remote.close();
  }

  /** Canonical destination or `invalid-argument`. */
  private canonical(target: string): string {
    const canonical = normalizeTarget(target);
    if (canonical !== target)
      throw new HostError('invalid-argument', `invalid SSH destination: ${target}`);
    return canonical;
  }

  remote(target: string): SshRemote {
    const canonical = this.canonical(target);
    let remote = this.remotes.get(canonical);
    if (!remote) {
      remote = new SshRemote({
        target: canonical,
        connections: this.connections,
        env: this.options.helperEnv,
        cwd: this.options.controlDir,
        ...(this.options.swaps ? { swaps: this.options.swaps.forHost(`ssh:${canonical}`) } : {}),
      });
      this.remotes.set(canonical, remote);
    }
    return remote;
  }

  hostFor(workspace: Workspace): Host {
    const target = workspace.sshHost;
    if (target === undefined) throw new HostError('invalid-argument', 'workspace has no SSH host');
    const existing = this.hosts.get(workspace.id);
    if (existing && existing.id === `ssh:${target}`) return existing;
    const host = new SshHost({
      target,
      remote: this.remote(target),
      connections: this.connections,
      launcher: {
        create: async (args) => {
          const info = await this.options.launcher.create(args);
          if (this.sessionUsesTmux(workspace, args.id)) this.tmuxSessions.set(args.id, target);
          return info;
        },
      },
      terminalEnv: this.options.terminalEnv,
      localCwd: this.options.controlDir,
      useTmux: (sessionId) => this.sessionUsesTmux(workspace, sessionId),
      folder: (sessionId, cwd) => this.recoveredOrigin(sessionId)?.root ?? cwd,
      started: (sessionId, origin) => {
        this.options.origins.record(sessionId, { host: target, ...origin });
      },
      messages: this.options.messages,
    });
    this.hosts.set(workspace.id, host);
    return host;
  }

  /**
   * An SSH workspace follows its setting; a recovered session — in "Recovered sessions" of its
   * host or wherever its tab went — restarts the way it was started (folder, tmux), whatever the
   * workspace's settings say now.
   */
  private sessionUsesTmux(workspace: Workspace, sessionId: string): boolean {
    const origin = this.recoveredOrigin(sessionId);
    if (origin) return origin.tmux;
    if (workspace.kind === 'sessions') return this.options.origins.get(sessionId)?.tmux === true;
    return this.options.workspaces().find((w) => w.id === workspace.id)?.sshTmux === true;
  }

  private recoveredOrigin(sessionId: string): SshOrigin | undefined {
    return recoveredOrigin(this.options.workspaces(), sessionId, this.options.origins);
  }

  private targetsInUse(): Set<string> {
    const targets = new Set<string>();
    // Also recovered sessions kept on their host.
    for (const workspace of this.options.workspaces())
      if (workspace.kind !== 'local' && workspace.sshHost !== undefined)
        targets.add(workspace.sshHost);
    return targets;
  }

  /** After the workspace list changed: drop hosts of removed workspaces, end unused masters. */
  reconcile(): void {
    const ids = new Set(this.options.workspaces().map((w) => w.id));
    for (const id of this.hosts.keys()) if (!ids.has(id)) this.hosts.delete(id);
    const inUse = this.targetsInUse();
    for (const [target, remote] of this.remotes) {
      if (inUse.has(target)) continue;
      remote.close();
      this.remotes.delete(target);
      void this.connections.disconnect(target).then(() => {
        this.connections.forget(target);
      });
    }
  }

  /** "Quit and End All Sessions": end every master too. */
  async endAll(): Promise<void> {
    this.options.origins.clear();
    for (const remote of this.remotes.values()) remote.close();
    await this.connections.disconnectAll();
  }

  /**
   * The daemon reports the *local* cwd of a session's ssh process (our control directory) when
   * the remote shell does not announce its directory; that is never a remote path.
   */
  adjustInfo(info: SessionInfo): SessionInfo {
    // An SSH terminal's local process is `ssh` in the control dir: neither is the remote
    // working directory or foreground program, which the app cannot know — so both are unknown
    // (agent awareness then relies on in-band signals only; see docs/ARCHITECTURE.md).
    return info.cwd === this.options.controlDir ? { ...info, cwd: null, foreground: null } : info;
  }

  /** Whether the daemon session is an SSH terminal (the only sessions that run `ssh`). */
  isSshSession(info: SessionInfo): boolean {
    return info.file === SSH_BINARY;
  }

  /** Where an SSH session came from, when main started it (see sessions/origins.ts). */
  originOf(sessionId: string): SshOrigin | undefined {
    return this.options.origins.get(sessionId);
  }

  /** A terminal pane was closed: its remote tmux session (if any) ends too. */
  sessionClosed(sessionId: string): void {
    const origin = this.options.origins.get(sessionId);
    this.options.origins.forget(sessionId);
    const target =
      this.tmuxSessions.get(sessionId) ??
      this.tmuxTargetFromState(sessionId) ??
      (origin?.tmux === true ? origin.host : undefined);
    if (target === undefined) return;
    this.tmuxSessions.delete(sessionId);
    this.remote(target)
      .exec('tmux', ['kill-session', '-t', tmuxSessionName(sessionId)], { timeoutMs: 10_000 })
      .catch((error: unknown) => {
        this.options.logger.warn('could not end the remote tmux session', error);
      });
  }

  /** Sessions re-attached after a relaunch: find their tmux workspace in the saved state. */
  private tmuxTargetFromState(sessionId: string): string | undefined {
    for (const workspace of this.options.workspaces()) {
      if (workspace.kind !== 'ssh' || workspace.sshTmux !== true) continue;
      for (const tab of workspace.tabs) {
        const found = allItems(tab.layout).some(
          (item) => item.type === 'terminal' && item.props.sessionId === sessionId,
        );
        if (found) return workspace.sshHost;
      }
    }
    return undefined;
  }

  // --- IPC operations -------------------------------------------------------------------

  listHosts(): SshHostList {
    const { file, baseDir, override } = this.options.config;
    const hosts: SshHostEntry[] = parseSshConfig(file, nodeConfigIo, baseDir).map((host) => ({
      alias: host.alias,
      ...(host.hostName !== undefined ? { hostName: host.hostName } : {}),
      ...(host.user !== undefined ? { user: host.user } : {}),
      ...(host.port !== undefined ? { port: host.port } : {}),
    }));
    return { hosts, configFile: file, custom: override !== null };
  }

  statuses(): ConnectionStatus[] {
    for (const target of this.targetsInUse()) this.connections.status(target);
    return this.connections.statuses();
  }

  connect(target: string): Promise<ConnectionStatus> {
    return this.connections.connect(this.canonical(target));
  }

  async disconnect(target: string): Promise<null> {
    const canonical = this.canonical(target);
    this.remotes.get(canonical)?.close();
    await this.connections.disconnect(canonical);
    return null;
  }

  /** The remote home folder (needs a master). */
  async home(target: string): Promise<string> {
    const client = await this.remote(target).sftp();
    return client.realpath('.');
  }

  /** Folders inside `path` for the remote folder picker (directories and links to them). */
  async folders(target: string, path: string): Promise<RemoteFolder[]> {
    const entries = await this.remote(target).fs.readdir(path);
    return entries
      .filter((entry) => entry.type === 'directory' || entry.targetType === 'directory')
      .map((entry) => ({
        name: entry.name,
        path: posix.join(path, entry.name),
        hidden: entry.name.startsWith('.'),
      }))
      .sort((a, b) => Number(a.hidden) - Number(b.hidden) || a.name.localeCompare(b.name))
      .slice(0, MAX_FOLDERS);
  }

  /** What is at a remote path: 'directory', another type, or 'missing'. */
  async inspect(target: string, path: string): Promise<'directory' | 'file' | 'missing'> {
    try {
      const info = await this.remote(target).fs.stat(path);
      return info.type === 'directory' ? 'directory' : 'file';
    } catch (error) {
      if (error instanceof HostError && error.code === 'not-found') return 'missing';
      throw error;
    }
  }

  /** Real path of a remote folder (SFTP realpath: links resolved) and its broad-root reason. */
  async resolveFolder(
    target: string,
    path: string,
  ): Promise<{ path: string; broad: BroadRoot | null }> {
    const real = await this.remote(target).fs.realpath(path);
    return { path: real, broad: broadRemoteRoot(real) };
  }

  /** Whether tmux is installed on the workspace's host (only then the option is offered). */
  async tmuxAvailable(target: string): Promise<boolean> {
    try {
      const result = await this.remote(target).exec('tmux', ['-V'], { timeoutMs: 10_000 });
      return result.exitCode === 0;
    } catch (error) {
      if (
        error instanceof HostError &&
        (error.code === 'not-found' || error.code === 'unavailable')
      )
        return false;
      throw error;
    }
  }
}
