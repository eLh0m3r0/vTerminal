import { encodingLabel, eolLabel } from '@shared/documents/encoding';
import { useT } from '../../i18n';
import { useEditorStatus } from './store';
import './editor.css';

/** Status bar segment of the active editor: position, selection, indentation, format, language. */
export function EditorStatus({ itemId }: { readonly itemId: string }): React.JSX.Element | null {
  const t = useT();
  const info = useEditorStatus(itemId);
  if (!info) return null;
  return (
    <span
      className="editor-status"
      aria-label={t('editor.status.label')}
      data-editor-status={itemId}
    >
      {info.readOnly && (
        <span className="editor-status__item editor-status__item--muted">
          {t('editor.status.readOnly')}
        </span>
      )}
      <span className="editor-status__item">
        {t('editor.status.position', { line: info.line, column: info.column })}
        {info.selected > 0 && ` ${t('editor.status.selected', { count: info.selected })}`}
      </span>
      {info.cursors > 1 && (
        <span className="editor-status__item">
          {t('editor.status.cursors', { count: info.cursors })}
        </span>
      )}
      <span className="editor-status__item">
        {info.indent.useTabs
          ? t('editor.status.tabs', { size: info.indent.size })
          : t('editor.status.spaces', { size: info.indent.size })}
      </span>
      {info.format && (
        <>
          <span className="editor-status__item">{encodingLabel(info.format)}</span>
          <span className="editor-status__item">{eolLabel(info.format.eol)}</span>
        </>
      )}
      <span className="editor-status__item">{info.language ?? t('editor.status.plainText')}</span>
    </span>
  );
}
