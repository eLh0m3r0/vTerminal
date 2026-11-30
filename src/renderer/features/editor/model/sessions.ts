/**
 * One EditorSession per editor item: its own CodeMirror state (selection, undo history, folds)
 * that lives outside React, so switching items, tabs or panes keeps everything — the view is
 * only lent a host element while visible. Edits are forwarded through the TextDocument.
 */
import { closeBrackets } from '@codemirror/autocomplete';
import { findNext, findPrevious, gotoLine, openSearchPanel } from '@codemirror/search';
import {
  Annotation,
  EditorSelection,
  EditorState,
  Transaction,
  type ChangeSet,
  type StateEffect,
} from '@codemirror/state';
import {
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  lineNumbers,
} from '@codemirror/view';
import { t } from '../../../i18n';
import { useSettings } from '../../../store/settings';
import { setEditorStatus } from '../store';
import type { DocumentClient, TextDocument } from './documents';
import {
  configuredParts,
  createCompartments,
  effectiveIndent,
  indentExtension,
  phrases,
  staticExtensions,
  type Compartments,
} from './setup';

/** Marks transactions that carry changes made in another session (never re-forwarded). */
const remote = Annotation.define<boolean>();

export interface SessionHooks {
  /** The user changed the text in this session for the first time (pins preview items). */
  readonly onLocalEdit: () => void;
}

export class EditorSession implements DocumentClient {
  private state: EditorState;
  private view: EditorView | null = null;
  private readonly compartments: Compartments = createCompartments();
  private scroll = { top: 0, left: 0 };
  private statusFrame: number | null = null;
  private edited = false;

  constructor(
    readonly itemId: string,
    readonly document: TextDocument,
    private readonly hooks: SessionHooks,
  ) {
    this.state = EditorState.create({
      doc: document.text,
      extensions: [
        staticExtensions(),
        configuredParts(this.compartments, {
          settings: useSettings.getState().values,
          language: document.language,
          indentation: document.indentation,
          readOnly: document.readOnly,
          t,
        }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged || update.selectionSet || update.focusChanged) this.publishStatus();
        }),
      ],
    });
    document.clients.add(this);
  }

  get editorView(): EditorView | null {
    return this.view;
  }

  /** Shows the session in `parent` (one view at a time). */
  mount(parent: HTMLElement): EditorView {
    this.unmount();
    const view = new EditorView({
      state: this.state,
      parent,
      dispatchTransactions: (transactions, target) => {
        target.update(transactions);
        this.state = target.state;
        for (const transaction of transactions) {
          if (!transaction.docChanged || transaction.annotation(remote)) continue;
          this.document.localChange(this, transaction.changes);
          if (!this.edited) {
            this.edited = true;
            this.hooks.onLocalEdit();
          }
        }
      },
    });
    view.contentDOM.setAttribute('aria-label', t('editor.ariaLabel', { name: this.document.name }));
    this.view = view;
    view.scrollDOM.scrollTop = this.scroll.top;
    view.scrollDOM.scrollLeft = this.scroll.left;
    this.publishStatus();
    return view;
  }

  unmount(): void {
    const view = this.view;
    if (!view) return;
    this.scroll = { top: view.scrollDOM.scrollTop, left: view.scrollDOM.scrollLeft };
    this.state = view.state;
    view.destroy();
    this.view = null;
    if (this.statusFrame !== null) window.cancelAnimationFrame(this.statusFrame);
    this.statusFrame = null;
  }

  applyRemote(changes: ChangeSet): void {
    const spec = {
      changes,
      annotations: [remote.of(true), Transaction.addToHistory.of(false)],
    };
    if (this.view) this.view.dispatch(spec);
    else this.state = this.state.update(spec).state;
  }

  private reconfigure(effects: StateEffect<unknown>[]): void {
    if (this.view) this.view.dispatch({ effects });
    else this.state = this.state.update({ effects }).state;
  }

  refresh(): void {
    const settings = useSettings.getState().values;
    this.reconfigure([
      this.compartments.language.reconfigure(this.document.language ?? []),
      this.compartments.indent.reconfigure(indentExtension(settings, this.document.indentation)),
      this.compartments.readOnly.reconfigure(EditorState.readOnly.of(this.document.readOnly)),
    ]);
    this.publishStatus();
  }

  /** Live settings (font metrics are CSS variables and need no reconfiguration). */
  applySettings(): void {
    const settings = useSettings.getState().values;
    this.reconfigure([
      this.compartments.indent.reconfigure(indentExtension(settings, this.document.indentation)),
      this.compartments.wrap.reconfigure(
        settings['editor.wordWrap'] ? EditorView.lineWrapping : [],
      ),
      this.compartments.gutter.reconfigure(
        settings['editor.lineNumbers'] ? [lineNumbers(), highlightActiveLineGutter()] : [],
      ),
      this.compartments.activeLine.reconfigure(
        settings['editor.highlightActiveLine'] ? highlightActiveLine() : [],
      ),
      this.compartments.brackets.reconfigure(
        settings['editor.closeBrackets'] ? closeBrackets() : [],
      ),
    ]);
    this.publishStatus();
  }

  applyLanguage(): void {
    this.reconfigure([this.compartments.phrases.reconfigure(phrases(t))]);
    this.view?.contentDOM.setAttribute(
      'aria-label',
      t('editor.ariaLabel', { name: this.document.name }),
    );
  }

  /** Moves the cursor to a 1-based line/column and centres it. */
  reveal(line: number, column = 1): void {
    const doc = this.view?.state.doc ?? this.state.doc;
    const target = doc.line(Math.max(1, Math.min(line, doc.lines)));
    const pos = Math.min(target.from + Math.max(0, column - 1), target.to);
    const spec = {
      selection: EditorSelection.cursor(pos),
      effects: EditorView.scrollIntoView(pos, { y: 'center' }),
    };
    if (this.view) this.view.dispatch(spec);
    else this.state = this.state.update(spec).state;
  }

  /** Scrolls a 1-based line to the top without moving the cursor (Markdown view switches). */
  scrollToLine(line: number): void {
    const view = this.view;
    if (!view) return;
    const doc = view.state.doc;
    const pos = doc.line(Math.max(1, Math.min(line, doc.lines))).from;
    view.dispatch({ effects: EditorView.scrollIntoView(pos, { y: 'start' }) });
  }

  focus(): void {
    this.view?.focus();
  }

  openFind(): void {
    if (!this.view) return;
    this.view.focus();
    openSearchPanel(this.view);
  }

  /** Edit › Find / Find Next / Find Previous / Replace in this editor. */
  find(action: 'find' | 'next' | 'previous' | 'replace'): void {
    const view = this.view;
    if (!view) return;
    if (action === 'next') findNext(view);
    else if (action === 'previous') findPrevious(view);
    else {
      openSearchPanel(view);
      if (action === 'replace')
        view.dom.querySelector<HTMLInputElement>('.cm-search input[name="replace"]')?.focus();
    }
  }

  gotoLine(): void {
    if (!this.view) return;
    this.view.focus();
    gotoLine(this.view);
  }

  /** Text of the main selection (prefills workspace search). */
  selectedText(): string {
    const state = this.view?.state ?? this.state;
    const { from, to } = state.selection.main;
    return state.sliceDoc(from, to);
  }

  /** First visible line (preview scroll sync), 1-based. */
  topLine(): number {
    const view = this.view;
    if (!view) return 1;
    const block = view.lineBlockAtHeight(view.scrollDOM.scrollTop);
    return view.state.doc.lineAt(block.from).number;
  }

  private publishStatus(): void {
    if (this.statusFrame !== null || !this.view) return;
    this.statusFrame = window.requestAnimationFrame(() => {
      this.statusFrame = null;
      const view = this.view;
      if (!view) return;
      const { state } = view;
      const main = state.selection.main;
      const line = state.doc.lineAt(main.head);
      const selected = state.selection.ranges.reduce(
        (sum, range) => sum + range.to - range.from,
        0,
      );
      setEditorStatus(this.itemId, {
        line: line.number,
        column: main.head - line.from + 1,
        cursors: state.selection.ranges.length,
        selected,
        language: this.document.languageName,
        format: this.document.format,
        indent: effectiveIndent(useSettings.getState().values, this.document.indentation),
        readOnly: this.document.readOnly,
      });
    });
  }

  dispose(): void {
    this.unmount();
    this.document.clients.delete(this);
    setEditorStatus(this.itemId, null);
  }
}

const sessions = new Map<string, EditorSession>();

export function sessionFor(
  itemId: string,
  document: TextDocument,
  hooks: SessionHooks,
): EditorSession {
  const existing = sessions.get(itemId);
  if (existing && existing.document === document) return existing;
  existing?.dispose();
  const session = new EditorSession(itemId, document, hooks);
  sessions.set(itemId, session);
  return session;
}

export function findSession(itemId: string): EditorSession | undefined {
  return sessions.get(itemId);
}

export function disposeSession(itemId: string): void {
  sessions.get(itemId)?.dispose();
  sessions.delete(itemId);
}

/** Ends the sessions still bound to `document` (it is being released). */
export function disposeSessionsOf(document: TextDocument): void {
  for (const [itemId, session] of [...sessions]) {
    if (session.document !== document) continue;
    session.dispose();
    sessions.delete(itemId);
  }
}

useSettings.subscribe((state, previous) => {
  if (state.values !== previous.values)
    for (const session of sessions.values()) session.applySettings();
  if (state.translator !== previous.translator)
    for (const session of sessions.values()) session.applyLanguage();
});
