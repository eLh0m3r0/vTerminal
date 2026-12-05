import * as v from '../../schema';
import type { BroadRoot } from '../../state/broadRoots';
import { defineService, event, invoke } from '../define';

/** Answer to `browseTerminalFolder` (main/services/access/terminalFolder.ts). */
export type TerminalFolderResult =
  | { readonly kind: 'ok'; readonly root: string }
  /** Over-broad: shown only once the user chose to (`allowBroad`). */
  | { readonly kind: 'broad'; readonly reason: BroadRoot }
  | {
      readonly kind: 'unavailable';
      /**
       * remote: an SSH session (no folder reports); missing: no such folder; ended: the
       * session's process is gone; unconfirmed: its process is not in that folder.
       */
      readonly reason: 'remote' | 'missing' | 'ended' | 'unconfirmed';
    };

export const workspacesService = defineService(
  'workspaces',
  {
    pickFolder: invoke().returns<string | null>(),
    revealInFinder: invoke(v.canonicalPath()).returns<null>(),
    /**
     * Folders opened with the app before the renderer listened (argv, Dock drop); from now on
     * they arrive as `openFolder` events. Pull-based so none is lost while the renderer boots.
     */
    takePendingFolders: invoke().returns<string[]>(),
    /** Resolves a dropped/opened path; null when it does not exist. */
    /** Canonical spelling (realpath, on-disk case), and why it is an over-broad root, if it is. */
    inspectFolder: invoke(v.canonicalPath()).returns<{
      path: string;
      isDirectory: boolean;
      broad: BroadRoot | null;
    } | null>(),
    /**
     * Makes `path` — where the session's shell is — the explorer folder of a terminal-only
     * workspace of this Mac. `allowBroad`: the user chose to show an over-broad folder.
     */
    browseTerminalFolder: invoke(
      v.id(),
      v.id(),
      v.canonicalPath(),
      v.boolean(),
    ).returns<TerminalFolderResult>(),
  },
  {
    /** A folder was opened with the app (Dock drop, `open -a`, second launch). */
    openFolder: event<[path: string]>(),
  },
);
