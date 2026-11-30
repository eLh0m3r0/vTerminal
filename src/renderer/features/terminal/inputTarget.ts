import type { OpenSessionResult } from '@shared/ipc/services/sessions';

export interface ProcessIdentity {
  readonly pid: number | null;
  readonly createdAt: number;
}

/**
 * Who held input is for:
 * - `new`: the process being started (Restart) — whatever starts gets it;
 * - `first`: a terminal not live in this window yet (new tab, window reload, app start) — the
 *   session it attaches to, unless that turns out to be a new shell restored from a snapshot
 *   in place of the one the user saw. A terminal that was live before this page loaded (Reload
 *   Window; `seenBefore`) only gets a session that still exists: a `created` one is a brand-new
 *   shell the typed-blind input was not meant for. A genuinely new terminal gets `created`;
 * - `process`: exactly that process (a re-attach after the session service was lost); a
 *   recreated or restored session never gets it (it may be a password for the old `sudo`).
 */
export type InputTarget =
  | { readonly kind: 'new' }
  | { readonly kind: 'first'; readonly seenBefore: boolean }
  | { readonly kind: 'process'; readonly process: ProcessIdentity };

const SEEN_KEY = 'vterm.terminalsSeenLive';

/** Terminals that were live in this window before the page (re)loaded (survives Reload Window). */
export function seenIds(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.sessionStorage.getItem(SEEN_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : [];
  } catch {
    return [];
  }
}

export function markSeenLive(id: string): void {
  try {
    const ids = seenIds();
    if (ids.includes(id)) return;
    window.sessionStorage.setItem(SEEN_KEY, JSON.stringify([...ids, id].slice(-500)));
  } catch {
    // No storage: a reloaded terminal is then treated like a new one.
  }
}

export function reaches(target: InputTarget, result: OpenSessionResult): boolean {
  switch (target.kind) {
    case 'new':
      return true;
    case 'first':
      return target.seenBefore ? result.origin === 'existing' : result.origin !== 'restored';
    case 'process':
      return (
        result.origin === 'existing' &&
        result.attach.info.pid === target.process.pid &&
        result.attach.info.createdAt === target.process.createdAt
      );
  }
}
