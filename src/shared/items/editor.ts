import * as v from '../schema';

/** Editor item (track M2b). `preview` items are transient and replaced by the next preview open. */
export const editorItemProps = v.object({
  path: v.absolutePath(),
  preview: v.boolean(),
  /** 1-based position to reveal when the item opens (e.g. ⌘-click on "file.ts:12:3"). */
  line: v.optional(v.number({ int: true, min: 1 })),
  column: v.optional(v.number({ int: true, min: 1 })),
  /** Show an image (e.g. SVG) as text instead of rendering it. */
  asText: v.optional(v.boolean()),
  /** Markdown only: source (default), rendered, or both side by side — switched in place. */
  view: v.optional(v.oneOf(['source', 'preview', 'split'])),
});
export type EditorItemProps = v.Infer<typeof editorItemProps>;
export type MarkdownView = NonNullable<EditorItemProps['view']>;
