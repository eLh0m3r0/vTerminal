/**
 * Diff item (@codemirror/merge): working tree vs HEAD, or the unsaved buffer vs disk
 * ("Compare"). Side-by-side or unified, unchanged stretches collapsed, refreshed when the file
 * changes on disk (and, for Compare, live while the buffer is edited).
 */
import { ToolbarOverflow } from '../../components/ToolbarOverflow';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  getChunks,
  getOriginalDoc,
  MergeView,
  unifiedMergeView,
  type Chunk,
} from '@codemirror/merge';
import { syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState, type Extension, type Text } from '@codemirror/state';
import { EditorView, lineNumbers } from '@codemirror/view';
import { minimalChange } from '@shared/documents/sync';
import type { HeadResult, ReadResult } from '@shared/ipc/services/documents';
import { Button } from '../../components/Button';
import { bridge, call } from '../../ipc';
import { t as translate, useT } from '../../i18n';
import type { ItemViewProps } from '../../items/registry';
import { replaceItemProps } from '../../store/workspace';
import { openFile } from '../../workbench/open';
import { logWarning } from '../../workbench/report';
import { basename } from '../../workbench/paths';
import { ItemMessage } from '../editor/ItemMessage';
import {
  getDocument,
  highlightStyle,
  languageFor,
  openDocument,
  watchFile,
  type TextDocument,
} from '../editor/model';
import { editorTheme, phrases } from '../editor/model/setup';
import { useDocumentMeta } from '../editor/store';
import '../editor/editor.css';
import '../preview/preview.css';
import './diff.css';
import { errorDetail } from '../../workbench/errors';

type Sides =
  | { readonly kind: 'loading' }
  | { readonly kind: 'message'; readonly key: MessageState; readonly detail?: string }
  | {
      readonly kind: 'ready';
      readonly left: string;
      readonly right: string;
      /** New / deleted file note shown above the diff. */
      readonly note?: 'added' | 'deleted';
    };

type MessageState = 'notARepo' | 'noGit' | 'binary' | 'failed' | 'tooLarge' | 'notOpen';

function sidesFromHead(head: HeadResult, working: ReadResult): Sides {
  if (head.kind === 'not-a-repo') return { kind: 'message', key: 'notARepo' };
  if (head.kind === 'no-git') return { kind: 'message', key: 'noGit' };
  if (head.kind === 'binary' || working.kind === 'binary')
    return { kind: 'message', key: 'binary' };
  if (working.kind === 'large' || working.kind === 'too-large')
    return { kind: 'message', key: 'tooLarge' };
  if (working.kind === 'directory') return { kind: 'message', key: 'failed', detail: 'directory' };
  const right = working.kind === 'text' ? working.text : '';
  if (head.kind === 'absent') return { kind: 'ready', left: '', right, note: 'added' };
  if (working.kind === 'missing')
    return { kind: 'ready', left: head.text, right: '', note: 'deleted' };
  return { kind: 'ready', left: head.text, right };
}

function linesIn(doc: Text, from: number, to: number): number {
  if (to <= from) return 0;
  return doc.lineAt(Math.max(from, to - 1)).number - doc.lineAt(from).number + 1;
}

function stats(chunks: readonly Chunk[], a: Text, b: Text): { added: number; removed: number } {
  let added = 0;
  let removed = 0;
  for (const chunk of chunks) {
    removed += linesIn(a, chunk.fromA, Math.min(chunk.toA, a.length));
    added += linesIn(b, chunk.fromB, Math.min(chunk.toB, b.length));
  }
  return { added, removed };
}

function sideExtensions(language: Compartment): Extension[] {
  return [
    EditorState.readOnly.of(true),
    EditorView.editable.of(false),
    lineNumbers(),
    syntaxHighlighting(highlightStyle),
    editorTheme,
    phrases(translate),
    language.of([]),
  ];
}

/** Mounts the merge view(s) and keeps them in step with new content. */
function MergeSurface({
  left,
  right,
  layout,
  path,
  onStats,
}: {
  readonly left: string;
  readonly right: string;
  readonly layout: 'split' | 'unified';
  readonly path: string;
  readonly onStats: (value: { added: number; removed: number }) => void;
}): React.JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewsRef = useRef<{
    merge: MergeView | null;
    unified: EditorView | null;
    language: Compartment;
  } | null>(null);
  const contentRef = useRef({ left, right });
  const statsRef = useRef(onStats);
  useLayoutEffect(() => {
    statsRef.current = onStats;
    contentRef.current = { left, right };
  });

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;
    const language = new Compartment();
    const { left: a, right: b } = contentRef.current;
    const collapse = { margin: 3, minSize: 6 };
    let merge: MergeView | null = null;
    let unified: EditorView | null = null;
    const publish = (): void => {
      if (merge) statsRef.current(stats(merge.chunks, merge.a.state.doc, merge.b.state.doc));
      else if (unified) {
        const found = getChunks(unified.state);
        statsRef.current(
          found
            ? stats(found.chunks, getOriginalDoc(unified.state), unified.state.doc)
            : { added: 0, removed: 0 },
        );
      }
    };
    if (layout === 'split') {
      merge = new MergeView({
        a: { doc: a, extensions: sideExtensions(language) },
        b: {
          doc: b,
          extensions: [
            ...sideExtensions(language),
            EditorView.updateListener.of((update) => update.docChanged && publish()),
          ],
        },
        parent: host,
        collapseUnchanged: collapse,
        gutter: true,
        highlightChanges: true,
      });
    } else {
      unified = new EditorView({
        parent: host,
        state: EditorState.create({
          doc: b,
          extensions: [
            ...sideExtensions(language),
            unifiedMergeView({
              original: a,
              mergeControls: false,
              gutter: true,
              highlightChanges: true,
              collapseUnchanged: collapse,
            }),
            EditorView.updateListener.of((update) => update.docChanged && publish()),
          ],
        }),
      });
    }
    viewsRef.current = { merge, unified, language };
    publish();
    let alive = true;
    languageFor(basename(path))
      .load.then((support) => {
        if (!alive || !support) return;
        const effects = language.reconfigure(support);
        merge?.a.dispatch({ effects });
        merge?.b.dispatch({ effects });
        unified?.dispatch({ effects });
      })
      .catch((error: unknown) => {
        // Without highlighting the diff still works.
        logWarning('highlighting the diff failed', error);
      });
    return () => {
      alive = false;
      merge?.destroy();
      unified?.destroy();
      viewsRef.current = null;
    };
  }, [layout, path]);

  // New content (file changed, buffer edited): apply as minimal changes, keeping scroll.
  useEffect(() => {
    const views = viewsRef.current;
    if (!views) return;
    const update = (view: EditorView, value: string): void => {
      const change = minimalChange(view.state.doc.toString(), value);
      if (change) view.dispatch({ changes: change });
    };
    if (views.merge) {
      update(views.merge.a, left);
      update(views.merge.b, right);
    } else if (views.unified) {
      update(views.unified, right);
      // The original side of a unified view cannot be patched in place; remount on change.
    }
  }, [left, right]);

  return <div ref={hostRef} className="diff-view__host" />;
}

export default function DiffView({ item, workspace }: ItemViewProps<'diff'>): React.JSX.Element {
  const t = useT();
  const { path } = item.props;
  const against = item.props.against ?? 'head';
  const layout = item.props.layout ?? 'split';
  const [sides, setSides] = useState<Sides>({ kind: 'loading' });
  const [version, setVersion] = useState(0);
  const [counts, setCounts] = useState<{ added: number; removed: number } | null>(null);
  const meta = useDocumentMeta(workspace.id, path);
  const document: TextDocument | undefined =
    meta?.status === 'ready' ? getDocument(meta.key) : undefined;
  const name = basename(path);

  useEffect(
    () =>
      watchFile(workspace.id, path, () => {
        setVersion((current) => current + 1);
      }),
    [workspace.id, path],
  );

  // Compare: the right side is the live buffer (Text identity changes with every edit).
  const subscribe = useCallback(
    (listener: () => void) =>
      document && against === 'disk' ? document.onChange(listener) : () => undefined,
    [document, against],
  );
  const bufferText = useSyncExternalStore(subscribe, () =>
    against === 'disk' && document ? document.text : null,
  );
  const liveBuffer = useMemo(() => bufferText?.toString() ?? null, [bufferText]);

  useEffect(() => {
    let cancelled = false;
    const load = async (): Promise<Sides> => {
      if (against === 'head') {
        const [head, working] = await Promise.all([
          call(bridge.documents.head(workspace.id, path)),
          call(bridge.documents.read(workspace.id, path, { allowLarge: false })),
        ]);
        return sidesFromHead(head, working);
      }
      const doc = await openDocument(workspace.id, path);
      if (!doc) return { kind: 'message', key: 'notOpen' };
      const disk = await doc.diskText();
      return {
        kind: 'ready',
        left: disk ?? '',
        right: '',
        ...(disk === null ? { note: 'deleted' as const } : {}),
      };
    };
    load()
      .then((next) => {
        if (!cancelled) setSides(next);
      })
      .catch((error: unknown) => {
        if (!cancelled) setSides({ kind: 'message', key: 'failed', detail: errorDetail(error) });
      });
    return () => {
      cancelled = true;
    };
  }, [workspace.id, path, against, version]);

  const setLayout = (next: 'split' | 'unified'): void => {
    replaceItemProps(item.id, (current) =>
      current.type === 'diff' ? { ...current, props: { ...current.props, layout: next } } : current,
    );
  };

  const toolbar = (
    <div
      className="preview-toolbar diff-view__toolbar"
      role="toolbar"
      aria-label={t('diff.label', { name })}
    >
      <span className="diff-view__side" data-overflow="narrow">
        {t(against === 'head' ? 'diff.side.head' : 'diff.side.disk')}
      </span>
      <span className="diff-view__arrow" aria-hidden="true" data-overflow="narrow">
        →
      </span>
      <span className="diff-view__side" data-overflow="narrow">
        {t(against === 'head' ? 'diff.side.workingTree' : 'diff.side.buffer')}
      </span>
      {counts && sides.kind === 'ready' && (
        <span className="diff-view__stats" data-diff-stats>
          <span className="diff-view__added">+{counts.added}</span>{' '}
          <span className="diff-view__removed">−{counts.removed}</span>
        </span>
      )}
      <span className="preview-toolbar__spacer" />
      {against === 'disk' && document && (
        <>
          <Button
            variant="ghost"
            data-overflow="narrow"
            onClick={() => void document.reloadFromDisk()}
          >
            {t('diff.useDisk')}
          </Button>
          <Button variant="ghost" data-overflow="narrow" onClick={() => void document.keepMine()}>
            {t('diff.keepMine')}
          </Button>
        </>
      )}
      <Button variant="ghost" data-overflow="narrow" onClick={() => openFile({ path })}>
        {t('diff.openFile')}
      </Button>
      <div className="preview-modes" role="radiogroup" aria-label={t('diff.layout.label')}>
        {(['split', 'unified'] as const).map((candidate) => (
          <button
            key={candidate}
            type="button"
            role="radio"
            aria-checked={candidate === layout}
            className="preview-modes__option"
            onClick={() => setLayout(candidate)}
          >
            {t(`diff.layout.${candidate}`)}
          </button>
        ))}
      </div>
      <ToolbarOverflow
        actions={[
          ...(against === 'disk' && document
            ? [
                {
                  id: 'disk',
                  label: t('diff.useDisk'),
                  run: () => void document.reloadFromDisk(),
                },
                { id: 'mine', label: t('diff.keepMine'), run: () => void document.keepMine() },
              ]
            : []),
          { id: 'open', label: t('diff.openFile'), run: () => openFile({ path }) },
        ]}
      />
    </div>
  );

  let body: React.JSX.Element;
  if (sides.kind === 'loading')
    body = <ItemMessage icon="diff" busy title={t('diff.state.loading')} />;
  else if (sides.kind === 'message')
    body = (
      <ItemMessage
        icon={sides.key === 'failed' ? 'error' : 'diff'}
        tone={sides.key === 'failed' ? 'danger' : 'neutral'}
        title={
          sides.key === 'failed'
            ? t('diff.state.failed', { message: sides.detail ?? '' })
            : t(`diff.state.${sides.key}`)
        }
      />
    );
  else {
    const right = liveBuffer ?? sides.right;
    const identical = sides.left === right;
    body = (
      <>
        {(sides.note ?? (identical ? 'identical' : null)) && (
          <div className="diff-view__note" role="status">
            {sides.note
              ? t(`diff.state.${sides.note}`)
              : t(against === 'head' ? 'diff.state.identical' : 'diff.state.identicalDisk')}
          </div>
        )}
        <MergeSurface
          key={layout === 'unified' ? `${layout}-${sides.left.length}-${version}` : layout}
          left={sides.left}
          right={right}
          layout={layout}
          path={path}
          onStats={setCounts}
        />
      </>
    );
  }

  return (
    <div className="diff-view" data-diff={against}>
      {toolbar}
      {body}
    </div>
  );
}
