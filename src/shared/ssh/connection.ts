/**
 * Connection state of one SSH destination, as shown in the sidebar, status bar, explorer and
 * terminal overlays. Main owns the state machine (src/main/services/ssh/connections.ts).
 */

export type ConnectionState =
  /** No master connection. */
  | 'disconnected'
  /** A terminal or background attempt is establishing the master. */
  | 'connecting'
  /** The host needs interaction (password, passphrase, new host key) in a terminal. */
  | 'needs-auth'
  | 'connected'
  /** The master went away without the user asking for it. */
  | 'lost';

/** Why the last attempt failed (ssh's own message is kept alongside). */
export type ConnectionProblem =
  'auth' | 'host-key-unknown' | 'host-key-changed' | 'unreachable' | 'other';

export interface ConnectionStatus {
  /** Canonical destination (`Workspace.sshHost`). */
  readonly target: string;
  readonly state: ConnectionState;
  readonly problem?: ConnectionProblem;
  /** ssh's own message for the problem (never rewritten, never containing secrets). */
  readonly message?: string;
}

/** Classifies ssh's stderr (OpenSSH messages are not localised). */
export function classifySshError(stderr: string): ConnectionProblem {
  if (/REMOTE HOST IDENTIFICATION HAS CHANGED|Host key for .* has changed/i.test(stderr))
    return 'host-key-changed';
  if (/Host key verification failed|host key is known|authenticity of host/i.test(stderr))
    return 'host-key-unknown';
  if (
    /Permission denied|Too many authentication failures|passphrase|password|Authentication failed/i.test(
      stderr,
    )
  )
    return 'auth';
  if (
    /Could not resolve hostname|Connection refused|timed out|No route to host|Network is unreachable|Connection closed by|Connection reset|kex_exchange_identification|Name or service not known/i.test(
      stderr,
    )
  )
    return 'unreachable';
  return 'other';
}

/** The meaningful tail of ssh's stderr: last non-empty lines, without debug noise. */
export function sshMessage(stderr: string, maxLines = 4): string {
  return stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !line.startsWith('debug'))
    .slice(-maxLines)
    .join('\n')
    .slice(0, 1000);
}

/** Whether a terminal line is ssh's own report about the connection (not remote output). */
export function isSshReport(line: string): boolean {
  return /^(ssh: |client_loop: |Connection (to|closed|reset|timed out)|Shared connection to |mux_client|Timeout, server|packet_write_wait|Read from remote host|Received disconnect|kex_exchange_identification|Broken pipe|Control socket)/i.test(
    line.trim(),
  );
}

/** Problems a terminal sign-in can resolve. */
export const isInteractiveProblem = (problem: ConnectionProblem | undefined): boolean =>
  problem === 'auth' || problem === 'host-key-unknown';
