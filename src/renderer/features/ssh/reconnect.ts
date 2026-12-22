/**
 * Automatic reconnects of SSH terminals (`ssh.autoReconnect`): how often each session was tried
 * and how long to wait. The bar that counts down is ./RemoteExitOverlay, a chunk of its own.
 */
import { useSsh } from './store';

/** ssh's exit status for "the connection failed or dropped". */
export const SSH_CONNECTION_ERROR = 255;
export const BACKOFF_SECONDS = [1, 2, 4, 8, 16, 30] as const;

export const attempts = new Map<string, { readonly host: string; count: number }>();

/** Delay before automatic attempt number `attempt` (0-based); null once we give up. */
export function backoffSeconds(attempt: number): number | null {
  return BACKOFF_SECONDS[attempt] ?? null;
}

/** Resets the attempt counters of a host's sessions (called when it is connected again). */
export function resetReconnectAttempts(host: string): void {
  for (const [session, entry] of attempts) if (entry.host === host) attempts.delete(session);
}

/** Clears a host's attempt counters whenever it becomes connected. Call once at startup. */
export function installReconnectReset(): void {
  useSsh.subscribe((state, previous) => {
    for (const [target, status] of Object.entries(state.statuses)) {
      if (status.state === 'connected' && previous.statuses[target]?.state !== 'connected')
        resetReconnectAttempts(target);
    }
  });
}
