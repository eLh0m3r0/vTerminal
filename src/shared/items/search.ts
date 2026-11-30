import * as v from '../schema';

/** Lengths the search UI enforces when the user types (state.json accepts no more). */
export const SEARCH_LIMITS = { query: 10_000, filter: 4000 } as const;

/** Workspace full-text search (track M2b). Options are optional so older state files parse. */
export const searchItemProps = v.object({
  query: v.string({ max: SEARCH_LIMITS.query }),
  caseSensitive: v.optional(v.boolean()),
  wholeWord: v.optional(v.boolean()),
  regex: v.optional(v.boolean()),
  include: v.optional(v.string({ max: SEARCH_LIMITS.filter })),
  exclude: v.optional(v.string({ max: SEARCH_LIMITS.filter })),
  /** Default true: honour .gitignore. */
  useIgnoreFiles: v.optional(v.boolean()),
  /** Include/exclude fields shown. */
  filters: v.optional(v.boolean()),
});
export type SearchItemProps = v.Infer<typeof searchItemProps>;
