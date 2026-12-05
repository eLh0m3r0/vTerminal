/**
 * What the explorer of a terminal-only workspace shows (pure; see ./terminalFolder). It is rooted
 * at the folder of the active terminal, and follows it without jumping around: while the shell
 * stays at or below the folder shown, the tree stays (and "Follow Terminal Folder" reveals the
 * cwd in it); only a cwd outside it — another tab, `cd ..`, `cd /elsewhere` — roots it anew.
 */
import { isSameOrInside } from '@shared/explorer/paths';
import type { BroadRoot } from '@shared/state/broadRoots';

/** The terminal the explorer follows and the folder it reports. */
export interface TerminalTarget {
  readonly sessionId: string;
  readonly cwd: string;
}

export type TerminalFolder =
  /** No terminal, or its folder is not known. */
  | { readonly kind: 'none' }
  /** SSH sessions: remote shells report no folder. */
  | { readonly kind: 'remote' }
  | { readonly kind: 'pending'; readonly target: TerminalTarget }
  | { readonly kind: 'ok'; readonly target: TerminalTarget; readonly root: string }
  /** Over-broad (home, the disk, …): shown once the user chooses to. */
  | { readonly kind: 'broad'; readonly target: TerminalTarget; readonly reason: BroadRoot }
  | {
      readonly kind: 'unavailable';
      readonly target: TerminalTarget;
      readonly reason: 'missing' | 'ended' | 'unconfirmed' | 'error';
      readonly message?: string;
    };

function sameTarget(a: TerminalTarget, b: TerminalTarget): boolean {
  return a.sessionId === b.sessionId && a.cwd === b.cwd;
}

/**
 * keep: what is shown stays; clear: nothing to show; request: ask main for the target's folder.
 * `force` asks again for a target that was refused before (Try Again, Show Its Files).
 */
export function terminalFolderStep(
  current: TerminalFolder | undefined,
  target: TerminalTarget | null,
  force = false,
): 'keep' | 'clear' | 'request' {
  if (target === null) return current?.kind === 'ok' ? 'keep' : 'clear';
  if (current?.kind === 'ok' && isSameOrInside(target.cwd, current.root)) return 'keep';
  if (
    !force &&
    (current?.kind === 'pending' || current?.kind === 'broad' || current?.kind === 'unavailable') &&
    sameTarget(current.target, target)
  )
    return 'keep';
  return 'request';
}
