/**
 * Everything that runs *through* the master of one destination: the shared SFTP session
 * (opened lazily, reopened after it died) and one-shot remote commands.
 */
import { spawn } from 'node:child_process';
import type { ExecOptions, ExecResult } from '@shared/host/types';
import { HostError } from '@shared/host/types';
import { classifySshError, sshMessage } from '@shared/ssh/connection';
import { execArgv, sftpArgv, SSH_BINARY } from './argv';
import type { SshConnections } from './connections';
import { decodeText, runSsh, type SshRunner } from './process';
import {
  execScript,
  NO_DIRECTORY_MARKER,
  NOT_FOUND_MARKER,
  remoteShellCommand,
} from './remoteShell';
import { processTransport, SftpClient } from './sftp/client';
import { SftpFs } from './sftp/fs';
import type { HostSwaps } from '../hosts/swapJournal';

export interface SshRemoteOptions {
  readonly target: string;
  readonly connections: SshConnections;
  readonly env: () => Readonly<Record<string, string>>;
  /** Local working directory for ssh processes. */
  readonly cwd: string;
  readonly run?: SshRunner;
  readonly requestTimeoutMs?: number;
  /** The destination's journal of swaps through a backup (repaired on the next connection). */
  readonly swaps?: HostSwaps;
}

export class SshRemote {
  readonly fs: SftpFs;
  private client: Promise<SftpClient> | null = null;
  private current: SftpClient | null = null;
  private readonly run: SshRunner;

  constructor(private readonly options: SshRemoteOptions) {
    this.run = options.run ?? runSsh;
    this.fs = new SftpFs({
      client: () => this.sftp(),
      ...(options.swaps ? { swaps: options.swaps } : {}),
    });
  }

  /** The shared SFTP session, (re)opened on demand through the master. */
  sftp(): Promise<SftpClient> {
    // A master we know is gone (disconnected, lost) takes its SFTP channel with it, but the
    // channel's process notices a moment later: never hand out a client of a dead master.
    if (
      this.current &&
      this.options.connections.status(this.options.target).state !== 'connected'
    ) {
      this.current.close();
      this.current = null;
    }
    if (this.current && !this.current.closed) return Promise.resolve(this.current);
    this.client ??= this.openSftp().then(
      (client) => {
        this.current = client;
        this.client = null;
        return client;
      },
      (error: unknown) => {
        this.client = null;
        throw error;
      },
    );
    return this.client;
  }

  private async openSftp(): Promise<SftpClient> {
    const { connections, target } = this.options;
    const invocation = await connections.requireMaster(target);
    const child = spawn(SSH_BINARY, sftpArgv(invocation), {
      cwd: this.options.cwd,
      env: this.options.env(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const client = await SftpClient.connect(processTransport(child), {
      ...(this.options.requestTimeoutMs !== undefined
        ? { timeoutMs: this.options.requestTimeoutMs }
        : {}),
    });
    client.onClose(() => {
      if (this.current === client) this.current = null;
      // The SFTP channel dies with the master: let the state machine look.
      void connections.check(target);
    });
    return client;
  }

  /** Runs `file args…` on the remote host through the master (never through a shell). */
  async exec(
    file: string,
    args: readonly string[],
    options: ExecOptions = {},
  ): Promise<ExecResult> {
    const { connections, target } = this.options;
    const invocation = await connections.requireMaster(target);
    const script = execScript(file, args, {
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.env !== undefined ? { env: options.env } : {}),
      ...(options.isolateEnv === true ? { isolateEnv: true } : {}),
    });
    const result = await this.run(execArgv(invocation, remoteShellCommand(script)), {
      env: this.options.env(),
      cwd: this.options.cwd,
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.maxOutputBytes !== undefined ? { maxOutputBytes: options.maxOutputBytes } : {}),
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      ...(options.signal !== undefined ? { signal: options.signal } : {}),
      ...(options.onStdout !== undefined ? { onStdout: options.onStdout } : {}),
    });
    const stderr = decodeText(result.stderr);
    if (result.exitCode === 127 && stderr.startsWith(NOT_FOUND_MARKER))
      throw new HostError('not-found', `${file} is not installed on ${target}`, file);
    if (result.exitCode === 127 && stderr.startsWith(NO_DIRECTORY_MARKER))
      throw new HostError('not-found', `no such directory on ${target}`, options.cwd);
    if (result.exitCode === 255 && result.stdout.byteLength === 0) {
      const problem = classifySshError(stderr);
      if (problem !== 'other' || /mux_client|control socket|master/i.test(stderr)) {
        void connections.check(target);
        throw new HostError('unavailable', sshMessage(stderr) || `connection to ${target} failed`);
      }
    }
    return result;
  }

  close(): void {
    this.current?.close();
    this.current = null;
  }
}
