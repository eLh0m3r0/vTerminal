/**
 * Builds the main-process SSH stack (connections, remote, host) against the throw-away sshd of
 * tests/e2e/helpers/sshd.ts, with a fake terminal launcher and a short private control dir.
 */
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { CreateArgs, SessionInfo } from '@shared/protocol/messages';
import type { ConnectionStatus } from '@shared/ssh/connection';
import type { Logger } from '../../../src/main/log';
import { helperEnv } from '../../../src/main/services/hosts/localHost';
import { SshConnections } from '../../../src/main/services/ssh/connections';
import { ensurePrivateDirectory } from '../../../src/main/services/ssh/controlDir';
import { SshRemote } from '../../../src/main/services/ssh/remote';
import { SshHost } from '../../../src/main/services/ssh/sshHost';
import { sshProcessesMentioning, type TestSshd } from '../../e2e/helpers/sshd';

export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

export interface SshStack {
  readonly controlDir: string;
  readonly connections: SshConnections;
  readonly statuses: ConnectionStatus[];
  readonly created: CreateArgs[];
  remote(target: string): SshRemote;
  host(target: string, options?: { tmux?: boolean }): SshHost;
  /** Disconnects every master and verifies that no ssh process of this stack survived. */
  dispose(): Promise<void>;
}

export function sshStack(sshd: TestSshd, name = 'cp'): SshStack {
  const controlDir = join(sshd.dir, name);
  mkdirSync(controlDir, { recursive: true });
  ensurePrivateDirectory(controlDir, process.getuid?.() ?? 0);
  const statuses: ConnectionStatus[] = [];
  const env = (): Record<string, string> => helperEnv(process.env);
  const connections = new SshConnections({
    controlDir,
    configFile: sshd.config,
    env,
    logger: silentLogger,
    onStatus: (status) => statuses.push(status),
  });
  const remotes = new Map<string, SshRemote>();
  const created: CreateArgs[] = [];
  const remote = (target: string): SshRemote => {
    let existing = remotes.get(target);
    if (!existing) {
      existing = new SshRemote({ target, connections, env, cwd: controlDir });
      remotes.set(target, existing);
    }
    return existing;
  };
  return {
    controlDir,
    connections,
    statuses,
    created,
    remote,
    host: (target, options = {}) =>
      new SshHost({
        target,
        remote: remote(target),
        connections,
        launcher: {
          create: (args) => {
            created.push(args);
            const info: SessionInfo = {
              id: args.id,
              pid: 1,
              file: args.spec.file,
              cols: args.spec.cols,
              rows: args.spec.rows,
              cwd: args.spec.cwd,
              foreground: null,
              title: '',
              status: 'running',
              exitCode: null,
              exitSignal: null,
              lastCommandExit: null,
              restored: false,
              createdAt: 0,
            };
            return Promise.resolve(info);
          },
        },
        terminalEnv: env,
        localCwd: controlDir,
        useTmux: () => options.tmux ?? false,
        messages: () => ({
          missingDirectory: (path) => `missing: ${path}`,
          runMissingFolder: (path) => `run folder missing: ${path}`,
          tmuxMissing: () => 'no tmux',
        }),
      }),
    dispose: async () => {
      for (const r of remotes.values()) r.close();
      await connections.disconnectAll();
      connections.dispose();
      const deadline = Date.now() + 5000;
      while (sshProcessesMentioning(controlDir).length > 0 && Date.now() < deadline)
        await new Promise((resolve) => setTimeout(resolve, 50));
      const left = sshProcessesMentioning(controlDir);
      if (left.length > 0) throw new Error(`ssh processes survived: ${left.join(', ')}`);
    },
  };
}
