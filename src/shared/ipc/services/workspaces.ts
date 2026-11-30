import * as v from '../../schema';
import type { BroadRoot } from '../../state/broadRoots';
import { defineService, event, invoke } from '../define';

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
  },
  {
    /** A folder was opened with the app (Dock drop, `open -a`, second launch). */
    openFolder: event<[path: string]>(),
  },
);
