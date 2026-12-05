/**
 * Which saved command a terminal session starts with (SPEC §4.2). A launch registers the run
 * for the new session id; the terminal's first attach asks for it and it is forgotten once the
 * session started — so a re-attach (another window load, a lost connection) or a restore after a
 * reboot never runs it again. Restart runs the terminal's saved command again (./run).
 */
import type { PaneItemOf } from '@shared/items';
import type { SessionRun } from '@shared/savedCommands/model';
import type { SessionLaunch } from '../terminal/controller';

const pending = new Map<string, SessionRun>();

export function registerPendingRun(sessionId: string, run: SessionRun): void {
  pending.set(sessionId, run);
}

/** The run a terminal's next attach should start with, if any. */
export async function sessionLaunch(
  item: PaneItemOf<'terminal'>,
  mode: 'open' | 'restart',
): Promise<SessionLaunch | null> {
  const { sessionId } = item.props;
  if (mode === 'open') {
    const run = pending.get(sessionId);
    return run ? { run } : null;
  }
  pending.delete(sessionId);
  if (!item.props.savedCommand) return null;
  return (await import('./run')).restartLaunch(item);
}

/** The session started: its launch is done. */
export function sessionAttached(sessionId: string): void {
  pending.delete(sessionId);
}
