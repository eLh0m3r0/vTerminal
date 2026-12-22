/** Data exchanged between the explorer UI and the main-process file service. */

/** What an entry is after following a symlink (a broken link counts as a file). */
export type EntryKind = 'file' | 'directory' | 'other';

export interface SymlinkInfo {
  /** The link's own text (`readlink`). */
  readonly target: string;
  /** broken: target missing; cycle: target is an ancestor of the link (would recurse forever). */
  readonly state: 'ok' | 'broken' | 'cycle';
  /** The resolved target lies outside the workspace root. */
  readonly outside: boolean;
}

export interface ExplorerEntry {
  readonly name: string;
  /** Logical absolute path (below the workspace root, through links as the user sees them). */
  readonly path: string;
  readonly kind: EntryKind;
  readonly size: number;
  readonly mtimeMs: number;
  /** When it was added to its folder (Finder's Date Added); only in listings with `added` dates. */
  readonly addedMs?: number;
  readonly link?: SymlinkInfo;
  /** Volume of a linked folder's target (Finder semantics: across volumes a drag copies). */
  readonly device?: number;
}

/**
 * Which date a listing carries: none, `mtimeMs` (and size) or `addedMs`. Reading only what the
 * sort order needs keeps folders with thousands of entries fast.
 */
export type ListingDates = 'none' | 'modified' | 'added';

export interface DirListing {
  readonly path: string;
  readonly entries: readonly ExplorerEntry[];
  readonly dates: ListingDates;
  /** Volume of the listed folder, where the host knows it. */
  readonly device?: number;
}

export type RootStatus =
  | { readonly kind: 'ok' }
  | { readonly kind: 'missing' }
  /** The root folder was renamed or moved (same inode found next to it). */
  | { readonly kind: 'moved'; readonly path: string };

/**
 * copy/move/duplicate: within the workspace's host; import: local paths (Finder) onto the host
 * (an upload for SSH workspaces); export: workspace paths into a local folder (download).
 */
export type TransferKind = 'copy' | 'move' | 'duplicate' | 'import' | 'export';

export interface TransferRequest {
  readonly jobId: string;
  readonly workspaceId: string;
  readonly kind: TransferKind;
  /** Workspace paths (copy/move/duplicate/export) or local paths (import, e.g. from Finder). */
  readonly sources: readonly string[];
  /**
   * Destination folder (ignored for duplicate: copies go next to their originals); a local
   * folder for export.
   */
  readonly targetDir: string;
  /** import only: move instead of copy (⌘-drop from Finder). */
  readonly move?: boolean;
}

export interface ItemError {
  readonly code: string;
  readonly message: string;
}

export interface TransferItemResult {
  readonly source: string;
  readonly target: string | null;
  readonly status: 'done' | 'skipped' | 'failed' | 'cancelled';
  /** A conflicting destination that was moved to Trash / removed to make room. */
  readonly replaced?: boolean;
  /**
   * The replaced item is in the Trash at a known place: `explorer.restoreReplaced` can put it
   * back (Undo). Absent for permanent replaces (hosts without a Trash).
   */
  readonly restorable?: boolean;
  readonly error?: ItemError;
}

export interface TransferResult {
  readonly items: readonly TransferItemResult[];
  readonly cancelled: boolean;
}

export interface TransferProgress {
  readonly jobId: string;
  readonly kind: TransferKind;
  readonly doneItems: number;
  readonly totalItems: number;
  readonly doneBytes: number;
  /** 0 while the size is unknown (moves, still scanning). */
  readonly totalBytes: number;
  readonly current: string;
}

export interface PathResult {
  readonly path: string;
  readonly error?: ItemError;
  /** Moved to the Trash at a known place: `explorer.restore` can put it back (Undo). */
  readonly restorable?: boolean;
}

export type GitCode = 'modified' | 'added' | 'untracked' | 'deleted' | 'conflicted' | 'renamed';

export interface GitSnapshot {
  /** false: not inside a repository (or git unavailable, see `error`). */
  readonly repo: boolean;
  readonly branch: string | null;
  /** HEAD is detached (branch then holds the short commit). */
  readonly detached: boolean;
  /** Working tree has changes (untracked files included). */
  readonly dirty: boolean;
  /**
   * Changed paths (logical absolute paths below the workspace root). Untracked folders are
   * reported as a whole and stand for everything below them.
   */
  readonly changes: Readonly<Record<string, GitCode>>;
  /** Ignored paths (directories stand for everything below them). */
  readonly ignored: readonly string[];
  /**
   * Which of the untracked / ignored paths git reported as folders (with a trailing slash). Only
   * they stand for what is below them: a symlink to a folder outside the repository is reported
   * as one file, and the files reached through it are not the repository's.
   */
  readonly folders?: readonly string[];
  readonly truncated: boolean;
  /** Why there is no status although there may be a repository (diagnostics, logged). */
  readonly error?: string;
  /** `git` is not installed on the workspace's host (the explorer says so, localised). */
  readonly gitMissing?: boolean;
}
