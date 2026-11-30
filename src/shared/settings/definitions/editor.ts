import * as v from '../../schema';
import { setting } from '../define';

/** Text editor (track M2b). The settings UI (M2d) builds its controls from these. */
export const editorSettings = {
  'editor.fontFamily': setting(
    v.string({ min: 1, max: 500 }),
    '"SF Mono", Menlo, Monaco, monospace',
  ),
  'editor.fontSize': setting(v.number({ min: 6, max: 72 }), 13),
  'editor.lineHeight': setting(v.number({ min: 1, max: 3 }), 1.5),
  /** Width of a tab character, and the indent size when nothing can be detected. */
  'editor.tabSize': setting(v.number({ int: true, min: 1, max: 16 }), 4),
  'editor.insertSpaces': setting(v.boolean(), true),
  /** Use the file's own indentation (tabs/spaces, width) when it is recognisable. */
  'editor.detectIndentation': setting(v.boolean(), true),
  'editor.wordWrap': setting(v.boolean(), false),
  /** How Markdown files open (each file then keeps the view it was last shown in). */
  'editor.markdownView': setting(v.oneOf(['source', 'preview', 'split']), 'source'),
  'editor.lineNumbers': setting(v.boolean(), true),
  'editor.highlightActiveLine': setting(v.boolean(), true),
  'editor.closeBrackets': setting(v.boolean(), true),
};
