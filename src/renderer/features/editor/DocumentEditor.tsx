/**
 * A CodeMirror editor bound to a document, with every state around it: loading, missing,
 * binary, large/too large, read errors, and banners for external changes, deletion, read-only
 * reasons and restored buffers. Used by editor items and by markdown previews (source modes).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Workspace } from '@shared/state/schema';
import { LARGE_FILE_BYTES, MAX_FILE_BYTES } from '@shared/documents/files';
import { encodingLabel } from '@shared/documents/encoding';
import { Button } from '../../components/Button';
import { bridge, call } from '../../ipc';
import { useT } from '../../i18n';
import { useSettings } from '../../store/settings';
import { takeItemFocus, useUi } from '../../store/ui';
import { closeItem } from '../../workbench/actions';
import { basename } from '../../workbench/paths';
import { reportError } from '../../workbench/report';
import { formatBytes } from './format';
import { Banner, ItemMessage, type BannerAction } from './ItemMessage';
import {
  findSession,
  getDocument,
  openCompare,
  openDocument,
  reopenDocument,
  saveDocument,
  sessionFor,
  type EditorSession,
} from './model';
import { setMeta, useDocumentMeta, useDocuments, type DocumentMeta } from './store';
import './editor.css';
import { userMessage } from '../../workbench/errors';

export interface DocumentEditorProps {
  readonly itemId: string;
  readonly workspace: Workspace;
  readonly path: string;
  readonly visible: boolean;
  readonly focused: boolean;
  /** Position to reveal once (cleared through `onRevealed`). */
  readonly reveal?: { readonly line: number; readonly column?: number };
  readonly onRevealed?: () => void;
  /** First edit in this item (pins preview items). */
  readonly onLocalEdit?: () => void;
  /** Scroll position changed (markdown scroll sync): first visible line. */
  readonly onTopLine?: (line: number) => void;
  /**
   * Markdown preview: the text stays mounted (save, find, undo, the unsaved state) but out of
   * sight; banners still show.
   */
  readonly textHidden?: boolean;
}

function editorStyle(
  values: ReturnType<typeof useSettings.getState>['values'],
): React.CSSProperties {
  return {
    '--editor-font-family': values['editor.fontFamily'],
    '--editor-font-size': `${values['editor.fontSize']}px`,
    '--editor-line-height': String(values['editor.lineHeight']),
  } as React.CSSProperties;
}

function useBanner(
  meta: DocumentMeta,
  workspaceId: string,
  path: string,
): { tone: 'info' | 'warning' | 'danger'; message: string; actions: BannerAction[] } | null {
  const t = useT();
  const document = getDocument(meta.key);
  if (!document) return null;
  if (meta.disk === 'conflict') {
    return {
      tone: 'warning',
      message: t('editor.banner.conflict'),
      actions: [
        { label: t('editor.banner.compare'), onClick: () => openCompare(document) },
        { label: t('editor.banner.keepMine'), onClick: () => void document.keepMine() },
        {
          label: t('editor.banner.reload'),
          onClick: () => void document.reloadFromDisk(),
          primary: true,
        },
      ],
    };
  }
  if (meta.disk === 'deleted') {
    return {
      tone: 'warning',
      message: t('editor.banner.deleted'),
      actions: [
        {
          label: t('editor.banner.save'),
          primary: true,
          onClick: () => void saveDocument(workspaceId, path),
        },
      ],
    };
  }
  if (meta.readOnlyReason === 'lossy') {
    return {
      tone: 'info',
      message: t('editor.banner.lossy', {
        encoding: encodingLabel(meta.format ?? { encoding: 'utf8', bom: false }),
      }),
      actions: [],
    };
  }
  if (meta.readOnlyReason === 'large')
    return { tone: 'info', message: t('editor.banner.readOnlyLarge'), actions: [] };
  if (meta.restored && meta.dirty) {
    return {
      tone: 'info',
      message: t('editor.banner.restored'),
      actions: [
        { label: t('editor.banner.compare'), onClick: () => openCompare(document) },
        {
          label: t('editor.banner.dismiss'),
          onClick: () => {
            setMeta(meta.key, { workspaceId, path, restored: false });
          },
        },
      ],
    };
  }
  return null;
}

function TextSurface({
  props,
  meta,
}: {
  readonly props: DocumentEditorProps;
  readonly meta: DocumentMeta;
}): React.JSX.Element {
  const { itemId, workspace, path, visible, focused, reveal, onRevealed, onTopLine } = props;
  const hostRef = useRef<HTMLDivElement>(null);
  const document = getDocument(meta.key);
  const banner = useBanner(meta, workspace.id, path);
  const hooksRef = useRef(props);
  useLayoutEffect(() => {
    hooksRef.current = props;
  });

  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host || !document) return undefined;
    const session: EditorSession = sessionFor(itemId, document, {
      onLocalEdit: () => hooksRef.current.onLocalEdit?.(),
    });
    const view = session.mount(host);
    const onScroll = (): void => {
      hooksRef.current.onTopLine?.(session.topLine());
    };
    view.scrollDOM.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      view.scrollDOM.removeEventListener('scroll', onScroll);
      session.unmount();
    };
  }, [itemId, document]);

  const line = reveal?.line;
  const column = reveal?.column;
  useEffect(() => {
    if (!document || line === undefined) return;
    const session = findSession(itemId);
    session?.reveal(line, column);
    if (visible) session?.focus();
    onRevealed?.();
  }, [document, itemId, line, column, visible, onRevealed]);

  const focusRequested = useUi((state) => state.focusItem === itemId);
  useEffect(() => {
    if (!document || !visible) return;
    if (focusRequested && takeItemFocus(itemId)) {
      findSession(itemId)?.focus();
      return;
    }
    const active = window.document.activeElement;
    // Never steal focus from a text field (find bars, inline rename, quick open…) or from the
    // explorer: a single click there previews the file while the keyboard stays in the tree.
    const typing =
      (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) &&
      !hostRef.current?.contains(active);
    const browsing = active instanceof Element && active.closest('[data-explorer]') !== null;
    if (focused && !typing && !browsing && !props.textHidden) findSession(itemId)?.focus();
  }, [document, itemId, visible, focused, focusRequested, props.textHidden]);

  useEffect(() => {
    if (onTopLine && document) onTopLine(findSession(itemId)?.topLine() ?? 1);
  }, [document, itemId, onTopLine]);

  return (
    <div className="document-editor">
      {banner && <Banner {...banner} />}
      <div
        ref={hostRef}
        className="document-editor__host"
        data-editor={itemId}
        hidden={props.textHidden}
      />
    </div>
  );
}

export function DocumentEditor(props: DocumentEditorProps): React.JSX.Element {
  const { workspace, path, itemId } = props;
  const t = useT();
  const locale = useSettings((state) => state.translator.locale);
  const values = useSettings((state) => state.values);
  const meta = useDocumentMeta(workspace.id, path);
  const canOpenExternally = useDocuments(
    (state) => state.hosts[workspace.id]?.openWithDefaultApp ?? false,
  );
  const [busy, setBusy] = useState(false);
  const name = basename(path);

  useEffect(() => {
    openDocument(workspace.id, path).catch((error: unknown) => {
      reportError(
        'editor.readFailed',
        { name: basename(path), message: userMessage(error) },
        error,
      );
    });
  }, [workspace.id, path]);

  const retry = (allowLarge: boolean): void => {
    setBusy(true);
    reopenDocument(workspace.id, path, { allowLarge })
      .catch((error: unknown) => {
        reportError('editor.readFailed', { name, message: userMessage(error) }, error);
      })
      .finally(() => {
        setBusy(false);
      });
  };
  const close = (): void => {
    void closeItem(itemId);
  };
  const size = (bytes: number | undefined): string => formatBytes(bytes ?? 0, locale);

  const content = ((): React.JSX.Element => {
    if (
      !meta ||
      meta.status === 'loading' ||
      busy ||
      (meta.status === 'ready' && !getDocument(meta.key))
    )
      return <ItemMessage icon="file" busy title={t('editor.loading', { name })} />;
    switch (meta.status) {
      case 'ready':
        return <TextSurface props={props} meta={meta} />;
      case 'missing':
        return (
          <ItemMessage
            icon="file"
            title={t('editor.state.missing.title')}
            body={t('editor.state.missing.body', { path })}
          >
            <Button onClick={close}>{t('editor.state.close')}</Button>
          </ItemMessage>
        );
      case 'directory':
        return (
          <ItemMessage
            icon="folder"
            title={t('editor.state.directory.title')}
            body={t('editor.state.directory.body', { path })}
          >
            <Button onClick={close}>{t('editor.state.close')}</Button>
          </ItemMessage>
        );
      case 'binary':
        return (
          <ItemMessage
            icon="file"
            title={t('editor.state.binary.title')}
            body={t('editor.state.binary.body', { name, size: size(meta.size) })}
          >
            {canOpenExternally && (
              <Button
                variant="primary"
                onClick={() => {
                  call(bridge.documents.openWithDefaultApp(workspace.id, path)).catch(
                    (error: unknown) => {
                      reportError(
                        'notices.openFailed',
                        { target: name, message: userMessage(error) },
                        error,
                      );
                    },
                  );
                }}
              >
                {t('editor.state.binary.openExternal')}
              </Button>
            )}
            <Button onClick={close}>{t('editor.state.close')}</Button>
          </ItemMessage>
        );
      case 'large':
        return (
          <ItemMessage
            icon="warning"
            title={t('editor.state.large.title')}
            body={t('editor.state.large.body', {
              name,
              size: size(meta.size),
              limit: size(LARGE_FILE_BYTES),
            })}
          >
            <Button variant="primary" onClick={() => retry(true)}>
              {t('editor.state.large.open')}
            </Button>
            <Button onClick={close}>{t('editor.state.close')}</Button>
          </ItemMessage>
        );
      case 'too-large':
        return (
          <ItemMessage
            icon="warning"
            title={t('editor.state.tooLarge.title')}
            body={t('editor.state.tooLarge.body', {
              name,
              size: size(meta.size),
              limit: size(MAX_FILE_BYTES),
            })}
          >
            <Button onClick={close}>{t('editor.state.close')}</Button>
          </ItemMessage>
        );
      case 'error':
        return (
          <ItemMessage
            icon="error"
            tone="danger"
            title={t('editor.state.error.title')}
            body={meta.message ?? ''}
          >
            <Button variant="primary" onClick={() => retry(false)}>
              {t('editor.state.error.retry')}
            </Button>
            <Button onClick={close}>{t('editor.state.close')}</Button>
          </ItemMessage>
        );
    }
  })();

  return (
    <div className="document-editor-root" style={editorStyle(values)}>
      {content}
    </div>
  );
}
