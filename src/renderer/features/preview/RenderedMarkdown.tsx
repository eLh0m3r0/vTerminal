/** Rendered Markdown with its loading and error states (lazy: the Markdown renderer's chunk). */
import { useEffect } from 'react';
import type { MessageKey } from '@shared/i18n';
import type { Workspace } from '@shared/state/schema';
import { useT } from '../../i18n';
import { basename } from '../../workbench/paths';
import { reportError } from '../../workbench/report';
import { userMessage } from '../../workbench/errors';
import { ItemMessage } from '../editor/ItemMessage';
import { getDocument, openDocument } from '../editor/model';
import { useDocumentMeta, type DocumentStatus } from '../editor/store';
import { MarkdownView } from './MarkdownView';

const STATE_TITLES: Readonly<Record<Exclude<DocumentStatus, 'ready' | 'loading'>, MessageKey>> = {
  binary: 'editor.state.binary.title',
  large: 'editor.state.large.title',
  'too-large': 'editor.state.tooLarge.title',
  missing: 'editor.state.missing.title',
  directory: 'editor.state.directory.title',
  error: 'editor.state.error.title',
};

/** Rendered Markdown of a file's document (shared by the editor's Markdown views and previews). */
export default function RenderedMarkdown({
  workspace,
  path,
  syncLine,
  onTopLine,
}: {
  readonly workspace: Workspace;
  readonly path: string;
  readonly syncLine?: number;
  readonly onTopLine?: (line: number) => void;
}): React.JSX.Element {
  const t = useT();
  const meta = useDocumentMeta(workspace.id, path);
  const document = meta?.status === 'ready' ? getDocument(meta.key) : undefined;
  useEffect(() => {
    openDocument(workspace.id, path).catch((error: unknown) => {
      reportError(
        'editor.readFailed',
        { name: basename(path), message: userMessage(error) },
        error,
      );
    });
  }, [workspace.id, path]);
  if (document)
    return (
      <MarkdownView
        workspace={workspace}
        path={path}
        document={document}
        {...(syncLine !== undefined ? { syncLine } : {})}
        {...(onTopLine ? { onTopLine } : {})}
      />
    );
  const status = meta?.status ?? 'loading';
  if (status === 'loading' || status === 'ready')
    return (
      <ItemMessage icon="preview" busy title={t('editor.loading', { name: basename(path) })} />
    );
  return <ItemMessage icon="warning" title={t(STATE_TITLES[status])} body={path} />;
}
