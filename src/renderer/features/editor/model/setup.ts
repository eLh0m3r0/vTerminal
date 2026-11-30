/**
 * CodeMirror configuration shared by every editor session: theme (design tokens and the theme's
 * syntax colours as CSS variables, so a theme switch needs no reconfiguration), keymaps, the
 * localised phrases, and the reconfigurable parts (compartments).
 */
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete';
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
  redo,
  undo,
} from '@codemirror/commands';
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  HighlightStyle,
  indentOnInput,
  indentUnit,
  LanguageDescription,
  syntaxHighlighting,
  type LanguageSupport,
} from '@codemirror/language';
import { languages } from '@codemirror/language-data';
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search';
import { Compartment, EditorState, type Extension } from '@codemirror/state';
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view';
import { tags } from '@lezer/highlight';
import type { Indentation } from '@shared/documents/indent';
import type { Translate } from '@shared/i18n';
import type { Settings } from '@shared/settings';

export const editorTheme = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--color-text)',
    backgroundColor: 'var(--color-surface)',
    fontSize: 'var(--editor-font-size)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    fontFamily: 'var(--editor-font-family)',
    lineHeight: 'var(--editor-line-height)',
  },
  '.cm-content': { caretColor: 'var(--color-accent)', padding: 'var(--space-2) 0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--color-accent)', borderLeftWidth: '2px' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    { backgroundColor: 'var(--color-selected)' },
  '.cm-activeLine': { backgroundColor: 'var(--color-hover)' },
  '.cm-selectionMatch': { backgroundColor: 'var(--color-accent-soft)' },
  '.cm-searchMatch': {
    backgroundColor: 'var(--color-accent-soft)',
    outline: '1px solid var(--color-border-strong)',
  },
  '.cm-searchMatch.cm-searchMatch-selected': { backgroundColor: 'var(--color-selected)' },
  '&.cm-focused .cm-matchingBracket': {
    backgroundColor: 'var(--color-accent-soft)',
    outline: '1px solid var(--color-accent)',
  },
  '&.cm-focused .cm-nonmatchingBracket': { color: 'var(--color-danger)' },
  '.cm-gutters': {
    backgroundColor: 'var(--color-surface)',
    color: 'var(--color-text-faint)',
    border: 'none',
    borderRight: '1px solid var(--color-divider)',
  },
  '.cm-activeLineGutter': {
    backgroundColor: 'var(--color-hover)',
    color: 'var(--color-text-muted)',
  },
  '.cm-lineNumbers .cm-gutterElement': { padding: '0 var(--space-3) 0 var(--space-5)' },
  '.cm-foldGutter .cm-gutterElement': { padding: '0 var(--space-1)', cursor: 'pointer' },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--color-accent-soft)',
    border: 'none',
    color: 'var(--color-text-muted)',
    padding: '0 var(--space-1)',
  },
  '.cm-tooltip': {
    backgroundColor: 'var(--color-elevated)',
    color: 'var(--color-text)',
    border: '1px solid var(--color-border)',
    borderRadius: 'var(--radius-sm)',
    boxShadow: '0 8px 24px -8px var(--color-shadow)',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--color-selected)',
    color: 'var(--color-selected-text)',
  },
  '.cm-panels': {
    backgroundColor: 'var(--color-elevated)',
    color: 'var(--color-text)',
    fontFamily: 'var(--font-ui)',
    fontSize: 'var(--text-sm)',
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--color-border)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--color-border)' },
  '.cm-panel.cm-search, .cm-panel.cm-gotoLine': {
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 'var(--space-2)',
    padding: 'var(--space-2) var(--space-3)',
  },
  '.cm-panel.cm-search br': { flexBasis: '100%', height: 0, content: '""' },
  '.cm-panel input[type=text], .cm-panel .cm-textfield': {
    backgroundColor: 'var(--color-input-background)',
    color: 'var(--color-text)',
    border: '1px solid var(--color-border-strong)',
    borderRadius: 'var(--radius-sm)',
    padding: 'var(--space-1) var(--space-2)',
    fontSize: 'var(--text-sm)',
    margin: 0,
  },
  '.cm-panel input[type=text]:focus, .cm-panel .cm-textfield:focus': {
    outline: 'var(--focus-ring-width) solid var(--color-focus-ring)',
    outlineOffset: '0',
  },
  '.cm-panel .cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--color-input-background)',
    color: 'var(--color-text)',
    border: '1px solid var(--color-border-strong)',
    borderRadius: 'var(--radius-sm)',
    padding: 'var(--space-1) var(--space-3)',
    fontSize: 'var(--text-sm)',
    margin: 0,
  },
  '.cm-panel .cm-button:hover': { backgroundColor: 'var(--color-hover)' },
  '.cm-panel label': {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 'var(--space-1)',
    color: 'var(--color-text-muted)',
    fontSize: 'var(--text-sm)',
  },
  '.cm-panel button[name=close]': {
    color: 'var(--color-text-muted)',
    fontSize: 'var(--text-lg)',
    right: 'var(--space-2)',
    top: 'var(--space-1)',
  },
  '.cm-specialChar': { color: 'var(--color-danger)' },
});

/**
 * Theme syntax tokens → Lezer tags, as documented with the themes (docs/ARCHITECTURE.md, "Editor
 * syntax tokens"): every built-in and imported theme is designed against this mapping.
 */
const highlightStyle = HighlightStyle.define([
  {
    tag: [
      tags.keyword,
      tags.modifier,
      tags.controlKeyword,
      tags.moduleKeyword,
      tags.definitionKeyword,
      tags.operatorKeyword,
    ],
    color: 'var(--syntax-keyword)',
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.character, tags.docString],
    color: 'var(--syntax-string)',
  },
  { tag: [tags.number, tags.integer, tags.float], color: 'var(--syntax-number)' },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment, tags.docComment],
    color: 'var(--syntax-comment)',
    fontStyle: 'italic',
  },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName), tags.macroName],
    color: 'var(--syntax-function)',
  },
  {
    tag: [tags.variableName, tags.definition(tags.variableName), tags.self],
    color: 'var(--syntax-variable)',
  },
  {
    tag: [tags.typeName, tags.className, tags.namespace, tags.standard(tags.typeName)],
    color: 'var(--syntax-type)',
  },
  {
    tag: [
      tags.bool,
      tags.null,
      tags.atom,
      tags.constant(tags.variableName),
      tags.standard(tags.variableName),
    ],
    color: 'var(--syntax-constant)',
  },
  {
    tag: [
      tags.operator,
      tags.derefOperator,
      tags.arithmeticOperator,
      tags.logicOperator,
      tags.compareOperator,
    ],
    color: 'var(--syntax-operator)',
  },
  { tag: [tags.punctuation, tags.bracket, tags.separator], color: 'var(--syntax-punctuation)' },
  { tag: [tags.tagName, tags.angleBracket], color: 'var(--syntax-tag)' },
  { tag: [tags.attributeName], color: 'var(--syntax-attribute)' },
  { tag: [tags.propertyName, tags.definition(tags.propertyName)], color: 'var(--syntax-property)' },
  { tag: [tags.regexp, tags.escape], color: 'var(--syntax-regexp)' },
  { tag: [tags.heading], color: 'var(--syntax-heading)', fontWeight: 'var(--weight-semibold)' },
  { tag: [tags.link, tags.url], color: 'var(--syntax-link)', textDecoration: 'underline' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: 'var(--weight-semibold)' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.invalid], color: 'var(--syntax-invalid)' },
  { tag: [tags.meta, tags.processingInstruction], color: 'var(--syntax-comment)' },
  { tag: [tags.inserted], color: 'var(--color-success)' },
  { tag: [tags.deleted], color: 'var(--color-danger)' },
]);

/** Highlighting for previews' code blocks too (class names map to the same tokens in CSS). */
export { highlightStyle };

/** English phrase (as CodeMirror names it) → message key. */
const PHRASES = {
  Find: 'editor.cm.find',
  Replace: 'editor.cm.replace',
  next: 'editor.cm.next',
  previous: 'editor.cm.previous',
  all: 'editor.cm.all',
  'match case': 'editor.cm.matchCase',
  regexp: 'editor.cm.regexp',
  'by word': 'editor.cm.byWord',
  replace: 'editor.cm.replaceOne',
  'replace all': 'editor.cm.replaceAll',
  close: 'editor.cm.close',
  'current match': 'editor.cm.currentMatch',
  'on line': 'editor.cm.onLine',
  'replaced $ matches': 'editor.cm.replacedMatches',
  'replaced match on line $': 'editor.cm.replacedOnLine',
  'Go to line': 'editor.cm.gotoLine',
  go: 'editor.cm.go',
  'folded code': 'editor.cm.foldedCode',
  unfold: 'editor.cm.unfold',
  to: 'editor.cm.to',
  'Fold line': 'editor.cm.foldLine',
  'Unfold line': 'editor.cm.unfoldLine',
  'Control character': 'editor.cm.controlCharacter',
  'Selection deleted': 'editor.cm.selectionDeleted',
  '$ unchanged lines': 'editor.cm.unchangedLines',
} as const;

export function phrases(t: Translate): Extension {
  const map: Record<string, string> = {};
  for (const [phrase, key] of Object.entries(PHRASES)) map[phrase] = t(key);
  return EditorState.phrases.of(map);
}

/** The native Edit menu's Undo/Redo arrive as beforeinput events; route them to CodeMirror. */
const nativeHistory = EditorView.domEventHandlers({
  beforeinput(event, view) {
    if (event.inputType === 'historyUndo') {
      event.preventDefault();
      return undo(view);
    }
    if (event.inputType === 'historyRedo') {
      event.preventDefault();
      return redo(view);
    }
    return false;
  },
});

export interface Compartments {
  readonly language: Compartment;
  readonly indent: Compartment;
  readonly wrap: Compartment;
  readonly gutter: Compartment;
  readonly activeLine: Compartment;
  readonly brackets: Compartment;
  readonly readOnly: Compartment;
  readonly phrases: Compartment;
}

export function createCompartments(): Compartments {
  return {
    language: new Compartment(),
    indent: new Compartment(),
    wrap: new Compartment(),
    gutter: new Compartment(),
    activeLine: new Compartment(),
    brackets: new Compartment(),
    readOnly: new Compartment(),
    phrases: new Compartment(),
  };
}

export interface SessionOptions {
  readonly settings: Settings;
  readonly language: LanguageSupport | null;
  readonly indentation: Indentation | null;
  readonly readOnly: boolean;
  readonly t: Translate;
}

export function indentExtension(settings: Settings, detected: Indentation | null): Extension {
  const useTabs = detected?.useTabs ?? !settings['editor.insertSpaces'];
  const size = detected && !detected.useTabs ? detected.size : settings['editor.tabSize'];
  return [
    EditorState.tabSize.of(useTabs ? settings['editor.tabSize'] : size),
    indentUnit.of(useTabs ? '\t' : ' '.repeat(size)),
  ];
}

export function effectiveIndent(
  settings: Settings,
  detected: Indentation | null,
): { useTabs: boolean; size: number } {
  const useTabs = detected?.useTabs ?? !settings['editor.insertSpaces'];
  return {
    useTabs,
    size: useTabs
      ? settings['editor.tabSize']
      : detected && !detected.useTabs
        ? detected.size
        : settings['editor.tabSize'],
  };
}

export function configuredParts(c: Compartments, o: SessionOptions): Extension[] {
  const s = o.settings;
  return [
    c.language.of(o.language ?? []),
    c.indent.of(indentExtension(s, o.indentation)),
    c.wrap.of(s['editor.wordWrap'] ? EditorView.lineWrapping : []),
    c.gutter.of(s['editor.lineNumbers'] ? [lineNumbers(), highlightActiveLineGutter()] : []),
    c.activeLine.of(s['editor.highlightActiveLine'] ? highlightActiveLine() : []),
    c.brackets.of(s['editor.closeBrackets'] ? closeBrackets() : []),
    c.readOnly.of(EditorState.readOnly.of(o.readOnly)),
    c.phrases.of(phrases(o.t)),
  ];
}

/** Everything that never changes during a session. */
export function staticExtensions(): Extension[] {
  return [
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    syntaxHighlighting(highlightStyle),
    bracketMatching(),
    rectangularSelection(),
    crosshairCursor(),
    highlightSelectionMatches(),
    autocompletion({ activateOnTyping: false }),
    search({ top: true }),
    nativeHistory,
    keymap.of([
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      indentWithTab,
    ]),
    editorTheme,
  ];
}

const languageCache = new Map<string, Promise<LanguageSupport | null>>();

/** The language pack for a file name, loaded lazily (each pack is its own chunk). */
export function languageFor(fileName: string): {
  name: string | null;
  load: Promise<LanguageSupport | null>;
} {
  const description = LanguageDescription.matchFilename(languages, fileName);
  if (!description) return { name: null, load: Promise.resolve(null) };
  let load = languageCache.get(description.name);
  if (!load) {
    // A pack that failed to load is not remembered: the next file of that language tries again.
    const name = description.name;
    load = description.load().catch(() => {
      languageCache.delete(name);
      return null;
    });
    languageCache.set(description.name, load);
  }
  return { name: description.name, load };
}
