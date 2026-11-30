import * as v from '../schema';

/** Preview item for markdown / images / PDF (track M2b). */
export const previewItemProps = v.object({
  path: v.absolutePath(),
  /** Markdown only: rendered (default), source and preview side by side, or source. */
  mode: v.optional(v.oneOf(['preview', 'split', 'source'])),
});
export type PreviewItemProps = v.Infer<typeof previewItemProps>;
