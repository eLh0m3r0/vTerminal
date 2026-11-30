import * as v from '../schema';

/**
 * Diff of one file (track M2b): `head` = working tree vs `HEAD` (default), `disk` = the unsaved
 * editor buffer vs the file on disk ("Compare" after an external change).
 */
export const diffItemProps = v.object({
  path: v.absolutePath(),
  against: v.optional(v.oneOf(['head', 'disk'])),
  /** Side-by-side (default) or unified. */
  layout: v.optional(v.oneOf(['split', 'unified'])),
});
export type DiffItemProps = v.Infer<typeof diffItemProps>;
