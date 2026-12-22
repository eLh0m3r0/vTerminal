import type {
  DirListing,
  GitSnapshot,
  PathResult,
  RootStatus,
  TransferProgress,
  TransferResult,
} from '../../explorer/types';
import type { ExplorerState } from '../../explorer/state';
import * as v from '../../schema';
import { defineService, event, invoke, send } from '../define';

const workspaceId = v.id();
const path = v.canonicalPath();
const paths = v.array(v.canonicalPath(), { max: 10_000 });

export const transferRequest = v.object({
  jobId: v.id(),
  workspaceId,
  kind: v.oneOf(['copy', 'move', 'duplicate', 'import', 'export']),
  sources: paths,
  targetDir: path,
  move: v.optional(v.boolean()),
});

/**
 * File explorer (track M2a). Every path is canonical and confined in main (ARCHITECTURE.md
 * "Path access"): below the workspace root, changes only where the real folder is inside the
 * real root, import sources only granted files (Finder) or other local workspaces' entries,
 * downloads only into the folder `pickDownloadFolder` returned. Operations go through the
 * workspace's Host, so local and SSH workspaces share this contract.
 */
export const explorerService = defineService(
  'explorer',
  {
    /** The last argument: which dates the sort order needs (`ListingDates`). */
    list: invoke(workspaceId, path, v.oneOf(['none', 'modified', 'added'])).returns<DirListing>(),
    /** Starts the recursive watcher of the workspace root (idempotent). */
    watch: invoke(workspaceId).returns<RootStatus>(),
    unwatch: send(workspaceId),
    create: invoke(workspaceId, path, v.oneOf(['file', 'directory'])).returns<null>(),
    /** Renames within the same folder; returns the new path. */
    rename: invoke(workspaceId, path, v.string({ min: 1, max: 1024 })).returns<string>(),
    /** Copy / move / duplicate / import / export with conflicts, progress events and cancel. */
    transfer: invoke(transferRequest).returns<TransferResult>(),
    /** Asks for a local folder to download into (null = cancelled); good for one `export`. */
    pickDownloadFolder: invoke().returns<string | null>(),
    cancel: send(v.id()),
    /** Local: moves to Trash. Remote: permanent delete after a confirmation. */
    delete: invoke(workspaceId, paths).returns<{ cancelled: boolean; items: PathResult[] }>(),
    /**
     * Undo of Move to Trash: puts items this service trashed (`restorable`) back at their
     * original paths. Never overwrites; an item already gone from the Trash fails `not-found`.
     */
    restore: invoke(workspaceId, paths).returns<PathResult[]>(),
    /**
     * Undo of a Replace (`TransferItemResult.restorable`): what is at each path now goes to the
     * Trash and the item the transfer replaced comes back from it.
     */
    restoreReplaced: invoke(workspaceId, paths).returns<PathResult[]>(),
    openDefault: invoke(workspaceId, path).returns<null>(),
    /** Native file drag (to Finder, other apps and our own drop targets). */
    startDrag: send(workspaceId, paths),
    git: invoke(workspaceId).returns<GitSnapshot>(),
    /** File paths for Finder-compatible copy/paste through the system clipboard. */
    writeClipboardFiles: send(paths),
    readClipboardFiles: invoke().returns<string[]>(),
    loadState: invoke().returns<ExplorerState>(),
    saveState: send(v.unknown()),
  },
  {
    /** Paths below the root changed (debounced FSEvents). */
    changed: event<[workspaceId: string, paths: string[]]>(),
    root: event<[workspaceId: string, status: RootStatus]>(),
    git: event<[workspaceId: string, snapshot: GitSnapshot]>(),
    progress: event<[progress: TransferProgress]>(),
  },
);
