import { create } from 'zustand';
import type { SessionInfo } from '@shared/protocol/messages';

/** Live session information pushed by the daemon (via main), keyed by session id. */
interface SessionsState {
  readonly infos: Readonly<Record<string, SessionInfo>>;
  /** Output arrived while the terminal was not visible. */
  readonly unread: Readonly<Record<string, true>>;
  /** A bell rang while the terminal was not visible. */
  readonly bell: Readonly<Record<string, true>>;
}

export const useSessions = create<SessionsState>(() => ({ infos: {}, unread: {}, bell: {} }));

export function setSessionInfo(info: SessionInfo): void {
  useSessions.setState((state) => ({ infos: { ...state.infos, [info.id]: info } }));
}

/**
 * The info an attach returned: taken when the attach started, so an `info` event of the same
 * process that arrived meanwhile (during a long replay, a burst of new tabs) is newer and stays
 * (QA Q4: tabs stuck on "/" from the moment the shell was still starting).
 */
export function setAttachedSessionInfo(info: SessionInfo): void {
  useSessions.setState((state) => {
    const known = state.infos[info.id];
    if (known && known.pid === info.pid && known.createdAt === info.createdAt) return state;
    return { infos: { ...state.infos, [info.id]: info } };
  });
}

export function markExited(id: string, exitCode: number | null, exitSignal: number | null): void {
  useSessions.setState((state) => {
    const info = state.infos[id];
    if (!info) return state;
    return { infos: { ...state.infos, [id]: { ...info, status: 'exited', exitCode, exitSignal } } };
  });
}

/**
 * A new process is being started in place of the ended one: no longer "exited" (keys such as
 * Enter, which restarts an exited terminal, are input for the new process from now on).
 */
export function markStarting(id: string): void {
  useSessions.setState((state) => {
    const info = state.infos[id];
    if (info?.status !== 'exited') return state;
    return {
      infos: {
        ...state.infos,
        [id]: { ...info, status: 'running', exitCode: null, exitSignal: null },
      },
    };
  });
}

function without<T>(record: Readonly<Record<string, T>>, id: string): Record<string, T> {
  const { [id]: _removed, ...rest } = record;
  return rest;
}

export function markUnread(id: string): void {
  if (useSessions.getState().unread[id]) return;
  useSessions.setState((state) => ({ unread: { ...state.unread, [id]: true } }));
}

export function markBell(id: string): void {
  if (useSessions.getState().bell[id]) return;
  useSessions.setState((state) => ({ bell: { ...state.bell, [id]: true } }));
}

export function markSeen(ids: readonly string[]): void {
  const { unread, bell } = useSessions.getState();
  if (!ids.some((id) => unread[id] ?? bell[id])) return;
  let nextUnread: Record<string, true> = { ...unread };
  let nextBell: Record<string, true> = { ...bell };
  for (const id of ids) {
    nextUnread = without(nextUnread, id);
    nextBell = without(nextBell, id);
  }
  useSessions.setState({ unread: nextUnread, bell: nextBell });
}

export function forgetSession(id: string): void {
  useSessions.setState((state) => ({
    infos: without(state.infos, id),
    unread: without(state.unread, id),
    bell: without(state.bell, id),
  }));
}

/** True when something other than the login shell runs in the foreground. */
export function runsForegroundProgram(info: SessionInfo | undefined): boolean {
  if (!info || info.status !== 'running' || !info.foreground) return false;
  const shell = info.file.slice(info.file.lastIndexOf('/') + 1);
  return info.foreground !== shell && info.foreground !== `-${shell}`;
}
