/**
 * Shown over an SSH terminal whose ssh process ended: the reason (ssh's last message), and
 * "Reconnect (↩)" / "Close (⌘W)". With `ssh.autoReconnect` a dropped connection (ssh exit 255)
 * is retried with exponential backoff; attempts reset once the host is connected again.
 */
import { useEffect, useState } from 'react';
import { formatKeybinding } from '@shared/commands/keybinding';
import { Button } from '../../components/Button';
import { keybindingFor } from '../../commands/registry';
import { isSshReport } from '@shared/ssh/connection';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { useSsh } from './store';

/** ssh's exit status for "the connection failed or dropped". */
export const SSH_CONNECTION_ERROR = 255;
export const BACKOFF_SECONDS = [1, 2, 4, 8, 16, 30] as const;

const attempts = new Map<string, { readonly host: string; count: number }>();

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

export interface RemoteExitOverlayProps {
  readonly sessionId: string;
  readonly host: string;
  readonly exit: { readonly code: number | null; readonly signal: number | null };
  /** Last line the terminal showed (usually ssh's own message). */
  readonly reason: string;
  readonly onReconnect: () => void;
  readonly onClose: () => void;
}

export function RemoteExitOverlay({
  sessionId,
  host,
  exit,
  reason,
  onReconnect,
  onClose,
}: RemoteExitOverlayProps): React.JSX.Element {
  const t = useT();
  const auto = useSettings((state) => state.values['ssh.autoReconnect']);
  const dropped = exit.code === SSH_CONNECTION_ERROR || (exit.signal !== null && exit.signal !== 0);
  // The pending automatic attempt: its delay and when the countdown started.
  const [pending, setPending] = useState<{ readonly delay: number; readonly since: number } | null>(
    () => {
      if (!auto || !dropped) return null;
      const delay = backoffSeconds((attempts.get(sessionId) ?? { count: 0 }).count);
      // Monotonic: a clock change must not stretch or skip the countdown.
      return delay === null ? null : { delay, since: performance.now() };
    },
  );
  const [now, setNow] = useState(() => pending?.since ?? 0);
  const gaveUp = auto && dropped && pending === null && (attempts.get(sessionId)?.count ?? 0) > 0;
  const remaining =
    pending === null
      ? 0
      : Math.min(
          pending.delay,
          Math.max(0, pending.delay - Math.floor((now - pending.since) / 1000)),
        );

  useEffect(() => {
    if (pending === null) return undefined;
    // Visible countdown only while this overlay is on screen.
    const tick = window.setInterval(() => {
      setNow(performance.now());
    }, 1000);
    const fire = window.setTimeout(() => {
      const entry = attempts.get(sessionId) ?? { host, count: 0 };
      entry.count += 1;
      attempts.set(sessionId, entry);
      onReconnect();
    }, pending.delay * 1000);
    return () => {
      window.clearInterval(tick);
      window.clearTimeout(fire);
    };
  }, [pending, sessionId, host, onReconnect]);

  const message =
    exit.code === SSH_CONNECTION_ERROR
      ? t('ssh.terminal.lost')
      : exit.signal !== null && exit.signal !== 0
        ? t('ssh.terminal.endedSignal', { signal: exit.signal })
        : t('ssh.terminal.ended', { code: exit.code ?? 0 });
  const restartKey = keybindingFor('terminal.restart');
  const closeKey = keybindingFor('item.close');
  return (
    <div
      className="exit-overlay ssh-exit"
      role="status"
      data-exit-code={exit.code ?? undefined}
      data-reconnecting={pending !== null ? 'true' : undefined}
    >
      <span className="exit-overlay__dot" aria-hidden="true" />
      <span className="ssh-exit__text">
        <span className="exit-overlay__message">{message}</span>
        {isSshReport(reason) && <span className="ssh-exit__reason">{reason}</span>}
        {pending !== null && (
          <span className="ssh-exit__countdown">
            {t('ssh.terminal.reconnecting', { seconds: remaining })}
          </span>
        )}
        {gaveUp && (
          <span className="ssh-exit__countdown">
            {t('ssh.terminal.gaveUp', { count: BACKOFF_SECONDS.length })}
          </span>
        )}
      </span>
      <Button variant="primary" icon="restart" onClick={onReconnect}>
        {pending !== null ? t('ssh.terminal.reconnectNow') : t('ssh.terminal.reconnect')}
        {restartKey && <kbd className="exit-overlay__key">{formatKeybinding(restartKey)}</kbd>}
      </Button>
      {pending !== null ? (
        <Button
          onClick={() => {
            setPending(null);
          }}
        >
          {t('ssh.terminal.cancelReconnect')}
        </Button>
      ) : (
        <Button onClick={onClose}>
          {t('terminal.exit.close')}
          {closeKey && <kbd className="exit-overlay__key">{formatKeybinding(closeKey)}</kbd>}
        </Button>
      )}
    </div>
  );
}
