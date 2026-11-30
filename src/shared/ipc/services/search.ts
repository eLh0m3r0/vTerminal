import * as v from '../../schema';
import { defineService, event, invoke, send } from '../define';

/** Workspace full-text search and the quick-open file list, both backed by ripgrep (track M2b). */

export const searchQuery = v.object({
  text: v.string({ min: 1, max: 10_000 }),
  caseSensitive: v.boolean(),
  wholeWord: v.boolean(),
  regex: v.boolean(),
  /** Comma-separated globs; empty = everything. */
  include: v.string({ max: 4000 }),
  exclude: v.string({ max: 4000 }),
  /** Honour .gitignore / .ignore files (and skip hidden-by-ignore files). */
  useIgnoreFiles: v.boolean(),
});
export type SearchQuery = v.Infer<typeof searchQuery>;

export interface SearchLine {
  /** 1-based line number. */
  readonly line: number;
  /** 1-based column of the first match in the full line. */
  readonly column: number;
  /** The line (possibly shortened around the matches). */
  readonly text: string;
  /** Match ranges as [start, end) UTF-16 offsets into `text`. */
  readonly ranges: readonly (readonly [number, number])[];
}

export interface SearchFileResult {
  /** Absolute path. */
  readonly path: string;
  readonly lines: readonly SearchLine[];
}

export type SearchProblem =
  | { readonly kind: 'invalid-pattern'; readonly message: string }
  | { readonly kind: 'unavailable'; readonly message: string }
  | { readonly kind: 'failed'; readonly message: string };

/**
 * Best-effort remote search (SPEC §7): ripgrep is missing on the host, so `grep -rIn` ran instead
 * (no ignore files; include/exclude globs are applied to grep's results, of which there are at
 * most `limit`).
 */
export interface SearchNotice {
  readonly kind: 'grep-fallback';
  readonly limit: number;
}

export interface SearchSummary {
  readonly files: number;
  readonly matches: number;
  /** Stopped at the result cap. */
  readonly truncated: boolean;
  readonly elapsedMs: number;
  readonly problem?: SearchProblem;
  readonly notice?: SearchNotice;
}

export interface FileList {
  /** Paths relative to the requested root, `/`-separated. */
  readonly files: readonly string[];
  readonly truncated: boolean;
  /** The list may be outdated: main is refreshing it and emits `filesChanged` when done. */
  readonly stale: boolean;
  /** Remote hosts without ripgrep are listed with `find` (no ignore files). */
  readonly tool?: 'rg' | 'find';
}

const searchId = v.id();
const workspaceId = v.id();

export const searchService = defineService(
  'search',
  {
    /** Starts a streaming search; results arrive as `results` events, then one `done`. */
    start: invoke(searchId, workspaceId, v.canonicalPath(), searchQuery).returns<null>(),
    cancel: send(searchId),
    /** All files under a root (cached per root, refreshed after file system changes). */
    listFiles: invoke(workspaceId, v.canonicalPath()).returns<FileList>(),
  },
  {
    results: event<[searchId: string, files: SearchFileResult[]]>(),
    done: event<[searchId: string, summary: SearchSummary]>(),
    /** A refreshed file list for a root is available. */
    filesChanged: event<[root: string]>(),
  },
);
