import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { retryableLazy } from '../../workbench/chunks';
import { fileKind } from '@shared/documents/files';
import { useT } from '../../i18n';
import type { ItemViewProps } from '../../items/registry';
import { replaceItemProps } from '../../store/workspace';
import { DocumentEditor, type DocumentEditorProps } from './DocumentEditor';
import { ItemMessage } from './ItemMessage';
import { pinItem } from './runtime';
import { markdownViewOf } from './markdownMode';
import { findSession } from './model';
import { basename } from '../../workbench/paths';

const MediaView = retryableLazy(() => import('../preview/MediaView'), 'media view');
const RenderedMarkdown = retryableLazy(
  () => import('../preview/RenderedMarkdown'),
  'markdown preview',
);

/** Editor item: text files in CodeMirror; images and PDFs open in their viewer. */
export default function EditorView({
  item,
  workspace,
  visible,
  focused,
}: ItemViewProps<'editor'>): React.JSX.Element {
  const t = useT();
  const { path, line, column, asText } = item.props;
  const kind = fileKind(path);
  const itemId = item.id;

  const onRevealed = useCallback(() => {
    replaceItemProps(itemId, (current) => {
      if (current.type !== 'editor') return current;
      const { line: _line, column: _column, ...props } = current.props;
      return { ...current, props };
    });
  }, [itemId]);
  const onLocalEdit = useCallback(() => {
    pinItem(itemId);
  }, [itemId]);

  if ((kind === 'image' || kind === 'pdf') && !asText) {
    return (
      <Suspense fallback={<ItemMessage icon="preview" busy title={t('common.loading')} />}>
        <MediaView
          itemId={itemId}
          workspace={workspace}
          path={path}
          kind={kind}
          {...(kind === 'image' && path.toLowerCase().endsWith('.svg')
            ? {
                onEditSource: () => {
                  replaceItemProps(itemId, (current) =>
                    current.type === 'editor'
                      ? { ...current, props: { ...current.props, asText: true, preview: false } }
                      : current,
                  );
                },
              }
            : {})}
        />
      </Suspense>
    );
  }
  const editorProps: DocumentEditorProps = {
    itemId,
    workspace,
    path,
    visible,
    focused,
    ...(line !== undefined
      ? { reveal: { line, ...(column !== undefined ? { column } : {}) } }
      : {}),
    onRevealed,
    onLocalEdit,
  };
  if (kind !== 'markdown') return <DocumentEditor {...editorProps} />;
  return <MarkdownEditor item={item} workspace={workspace} editorProps={editorProps} />;
}

/**
 * A Markdown file's views, in place (see ./markdownMode): the text editor stays mounted in every
 * view, so saving, find, undo, the unsaved dot and the banners never depend on the view. The
 * scroll position follows across switches by source line.
 */
function MarkdownEditor({
  item,
  workspace,
  editorProps,
}: {
  readonly item: ItemViewProps<'editor'>['item'];
  readonly workspace: ItemViewProps<'editor'>['workspace'];
  readonly editorProps: DocumentEditorProps;
}): React.JSX.Element {
  const t = useT();
  const view = markdownViewOf(item);
  // First source line in view of the text and of the rendered side.
  const [sourceLine, setSourceLine] = useState<number | undefined>(undefined);
  const [renderedLine, setRenderedLine] = useState<number | undefined>(undefined);
  const previous = useRef(view);
  useEffect(() => {
    // Back from Preview to the text: it opens where the rendered view was.
    const from = previous.current;
    previous.current = view;
    if (from !== 'preview' || view === 'preview' || renderedLine === undefined) return;
    const frame = window.requestAnimationFrame(() => {
      findSession(item.id)?.scrollToLine(renderedLine);
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [view, item.id, renderedLine]);
  return (
    <div className="preview-item markdown-item" data-mode={view}>
      <div className="preview-item__body">
        <div className="preview-item__source">
          <DocumentEditor
            {...editorProps}
            textHidden={view === 'preview'}
            onTopLine={setSourceLine}
          />
        </div>
        {view !== 'source' && (
          <div className="preview-item__rendered">
            <Suspense
              fallback={
                <ItemMessage
                  icon="preview"
                  busy
                  title={t('editor.loading', { name: basename(item.props.path) })}
                />
              }
            >
              <RenderedMarkdown
                workspace={workspace}
                path={item.props.path}
                {...(sourceLine !== undefined ? { syncLine: sourceLine } : {})}
                onTopLine={setRenderedLine}
              />
            </Suspense>
          </div>
        )}
      </div>
    </div>
  );
}
