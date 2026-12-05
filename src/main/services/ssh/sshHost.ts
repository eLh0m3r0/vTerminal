/**
 * `Host` for an SSH workspace: files over SFTP and commands through the shared master
 * (./remote.ts), terminals as `ssh -tt` sessions in the daemon that start in the workspace's
 * remote root. One instance per workspace (the tmux option is per workspace); the connection and
 * SFTP session are shared by every workspace on the same destination.
 */
import {
  HostError,
  type ExecOptions,
  type ExecResult,
  type Host,
  type HostFs,
  type HostWatcher,
  type SpawnedTerminal,
  type TerminalRequest,
} from '@shared/host/types';
import { REMOTE_CAPABILITIES } from '@shared/host/capabilities';
import type { TerminalLauncher } from '../hosts/localHost';
import { SSH_BINARY, terminalArgv } from './argv';
import type { SshConnections } from './connections';
import type { SshRemote } from './remote';
import { remoteShellCommand, terminalScript } from './remoteShell';

export interface SshHostMessages {
  /** Shown in the terminal when the remote root is gone. */
  missingDirectory(path: string): string;
  /** Shown when a saved command's remote folder is gone (the command does not run). */
  runMissingFolder(path: string): string;
  tmuxMissing(): string;
}

export interface SshHostOptions {
  readonly target: string;
  readonly remote: SshRemote;
  readonly connections: SshConnections;
  readonly launcher: TerminalLauncher;
  /** Environment of the local ssh process (agent socket, locale, TERM…). */
  readonly terminalEnv: () => Record<string, string>;
  /** Local cwd of ssh processes (the private control directory, never a remote path). */
  readonly localCwd: string;
  /** Whether this terminal runs inside remote tmux. */
  readonly useTmux: (sessionId: string) => boolean;
  /** The remote folder to start in (a recovered session: where it was started), else `cwd`. */
  readonly folder?: (sessionId: string, cwd: string) => string;
  /** A terminal was started: its remote folder and whether it runs in tmux. */
  readonly started?: (sessionId: string, origin: { root: string; tmux: boolean }) => void;
  readonly messages: () => SshHostMessages;
}

/** tmux session that belongs to a vTerminal session id. */
export const tmuxSessionName = (sessionId: string): string => `vterm-${sessionId}`;

export class SshHost implements Host {
  readonly kind = 'ssh' as const;
  readonly capabilities = REMOTE_CAPABILITIES;
  readonly id: string;
  readonly fs: HostFs;

  constructor(private readonly options: SshHostOptions) {
    this.id = `ssh:${options.target}`;
    this.fs = options.remote.fs;
  }

  exec(file: string, args: readonly string[], options?: ExecOptions): Promise<ExecResult> {
    return this.options.remote.exec(file, args, options);
  }

  async spawnTerminal(request: TerminalRequest): Promise<SpawnedTerminal> {
    const { connections, target } = this.options;
    const messages = this.options.messages();
    const { run } = request;
    // A saved command runs once, in its own shell: never inside the workspace's tmux session.
    const tmux = run === undefined && this.options.useTmux(request.sessionId);
    const cwd = this.options.folder?.(request.sessionId, request.cwd) ?? request.cwd;
    const script = terminalScript({
      cwd,
      missingDirectoryMessage:
        run !== undefined
          ? messages.runMissingFolder(run.folder ?? cwd)
          : messages.missingDirectory(cwd),
      ...(run !== undefined ? { run } : {}),
      ...(tmux
        ? {
            tmuxSession: tmuxSessionName(request.sessionId),
            tmuxMissingMessage: messages.tmuxMissing(),
          }
        : {}),
    });
    const args = terminalArgv(connections.invocation(target), remoteShellCommand(script));
    const info = await this.options.launcher.create({
      id: request.sessionId,
      spec: {
        file: SSH_BINARY,
        args,
        cwd: this.options.localCwd,
        env: this.options.terminalEnv(),
        cols: request.cols,
        rows: request.rows,
      },
      scrollback: request.scrollback,
      ...(request.restoreBanner !== undefined
        ? { restore: { banner: request.restoreBanner } }
        : {}),
    });
    connections.sessionStarted(target, request.sessionId);
    this.options.started?.(request.sessionId, { root: cwd, tmux });
    return { sessionId: info.id, pid: info.pid, file: info.file, cwd: request.cwd };
  }

  /** No remote watcher (`capabilities.watch` is false): the UI refreshes on focus and on demand. */
  watch(root: string): HostWatcher {
    throw new HostError('unavailable', 'remote folders are not watched', root);
  }
}
