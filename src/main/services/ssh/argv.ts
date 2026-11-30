/**
 * The one place where `ssh` command lines are built. Every invocation is an argv array for
 * `spawn(ssh, argv)` — never a shell string. Destinations are validated again here (no option
 * injection), remote commands come only from ./remoteShell (encoded, see there), and secrets are
 * never part of any argument: authentication happens interactively in a terminal or through the
 * user's agent/keys.
 *
 * Connection sharing: all invocations for a host use the same `ControlPath`. Terminals may
 * become the master (`ControlMaster=auto` + `ControlPersist`), so prompts appear in a pane;
 * helper invocations (exec, SFTP) only ever join an existing master (`ControlMaster=no`,
 * `BatchMode=yes`).
 */
import { isValidHostName, type SshTarget } from '@shared/ssh/target';

/** System OpenSSH client (SPEC §2: system binaries only). */
export const SSH_BINARY = '/usr/bin/ssh';

/** Keep-alives: a dead network is detected within ~45 s. */
export const SERVER_ALIVE_INTERVAL_S = 15;
export const SERVER_ALIVE_COUNT_MAX = 3;
/** How long an idle master stays up after its last client (terminal, SFTP) went away. */
export const CONTROL_PERSIST_S = 600;

export interface SshInvocation {
  /** `-F` file (tests via VTERM_SSH_CONFIG); null = ssh's own default config files. */
  readonly configFile: string | null;
  readonly controlPath: string;
  readonly target: SshTarget;
}

const USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;

function assertSafe(invocation: SshInvocation): void {
  const { target, controlPath, configFile } = invocation;
  if (!isValidHostName(target.host)) throw new Error(`invalid ssh host: ${target.host}`);
  if (target.user !== undefined && !USER.test(target.user))
    throw new Error(`invalid ssh user: ${target.user}`);
  if (
    target.port !== undefined &&
    !(Number.isInteger(target.port) && target.port > 0 && target.port < 65_536)
  )
    throw new Error(`invalid ssh port: ${String(target.port)}`);
  // ssh expands %-tokens and ~ in ControlPath; ours is a plain absolute path without either.
  if (!controlPath.startsWith('/') || /[%~\s\0]/.test(controlPath))
    throw new Error(`invalid control path: ${controlPath}`);
  if (configFile !== null && (!configFile.startsWith('/') || configFile.includes('\0')))
    throw new Error(`invalid ssh config path: ${configFile}`);
}

/** Options shared by every invocation, then the destination (after `--`). */
function common(invocation: SshInvocation, extra: readonly string[]): string[] {
  assertSafe(invocation);
  const { target, controlPath, configFile } = invocation;
  return [
    ...(configFile !== null ? ['-F', configFile] : []),
    '-o',
    `ControlPath=${controlPath}`,
    '-o',
    `ServerAliveInterval=${SERVER_ALIVE_INTERVAL_S}`,
    '-o',
    `ServerAliveCountMax=${SERVER_ALIVE_COUNT_MAX}`,
    ...extra,
    ...(target.user !== undefined ? ['-l', target.user] : []),
    ...(target.port !== undefined ? ['-p', String(target.port)] : []),
    '--',
    target.host,
  ];
}

const helperOptions = ['-o', 'BatchMode=yes', '-o', 'ControlMaster=no', '-T'];

/** Interactive terminal; may become the master and prompt for passwords/host keys in the pane. */
export function terminalArgv(invocation: SshInvocation, remoteCommand: string): string[] {
  return [
    '-tt',
    ...common(invocation, [
      '-o',
      'ControlMaster=auto',
      '-o',
      `ControlPersist=${CONTROL_PERSIST_S}`,
      '-o',
      'SendEnv=LANG',
      '-o',
      'SendEnv=LC_*',
    ]),
    remoteCommand,
  ];
}

/**
 * Background master without any prompt (agent / unencrypted keys only). Fails fast with ssh's
 * own message when the host needs interaction; that interaction then happens in a terminal.
 */
export function backgroundMasterArgv(invocation: SshInvocation): string[] {
  return [
    '-f',
    '-N',
    ...common(invocation, [
      '-o',
      'BatchMode=yes',
      '-o',
      'ControlMaster=yes',
      '-o',
      `ControlPersist=${CONTROL_PERSIST_S}`,
      '-o',
      'ConnectTimeout=15',
    ]),
  ];
}

/** `ssh -O check|exit`: talks to the master over its socket only. */
export function controlArgv(invocation: SshInvocation, command: 'check' | 'exit'): string[] {
  return ['-O', command, ...common(invocation, [])];
}

/** One remote command through the master (stdin/stdout/stderr are the program's). */
export function execArgv(invocation: SshInvocation, remoteCommand: string): string[] {
  return [...common(invocation, helperOptions), remoteCommand];
}

/** The SFTP subsystem through the master. */
export function sftpArgv(invocation: SshInvocation): string[] {
  return ['-s', ...common(invocation, helperOptions), 'sftp'];
}
