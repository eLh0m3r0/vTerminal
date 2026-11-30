import { Suspense, useState } from 'react';
import { retryableLazy } from '../../workbench/chunks';
import { fileKind } from '@shared/documents/files';
import type { ItemViewProps } from '../../items/registry';
import { useT } from '../../i18n';
import { replaceItemProps } from '../../store/workspace';
import { DocumentEditor } from '../editor/DocumentEditor';
import { ItemMessage } from '../editor/ItemMessage';
import RenderedMarkdown from './RenderedMarkdown';
import './preview.css';

const MediaView = retryableLazy(() => import('./MediaView'), 'media view');

type Mode = 'preview' | 'split' | 'source';
const MODES: readonly Mode[] = ['preview', 'split', 'source'];

function ModeSwitch({
  itemId,
  mode,
}: {
  readonly itemId: string;
  readonly mode: Mode;
}): React.JSX.Element {
  const t = useT();
  return (
    <div className="preview-modes" role="radiogroup" aria-label={t('preview.mode.label')}>
      {MODES.map((candidate) => (
        <button
          key={candidate}
          type="button"
          role="radio"
          aria-checked={candidate === mode}
          className="preview-modes__option"
          onClick={() => {
            replaceItemProps(itemId, (current) =>
              current.type === 'preview'
                ? { ...current, props: { ...current.props, mode: candidate } }
                : current,
            );
          }}
        >
          {t(`preview.mode.${candidate}`)}
        </button>
      ))}
    </div>
  );
}

/** Preview item: rendered markdown (with source / side-by-side modes), images and PDFs. */
export default function PreviewView({
  item,
  workspace,
  visible,
  focused,
}: ItemViewProps<'preview'>): React.JSX.Element {
  const t = useT();
  const { path } = item.props;
  const kind = fileKind(path);
  const mode: Mode = item.props.mode ?? 'preview';
  const [syncLine, setSyncLine] = useState<number | undefined>(undefined);

  if (kind === 'image' || kind === 'pdf') {
    return (
      <Suspense fallback={<ItemMessage icon="preview" busy title={t('common.loading')} />}>
        <MediaView itemId={item.id} workspace={workspace} path={path} kind={kind} />
      </Suspense>
    );
  }
  const editor = (
    <DocumentEditor
      itemId={item.id}
      workspace={workspace}
      path={path}
      visible={visible}
      focused={focused}
      {...(mode === 'split' ? { onTopLine: setSyncLine } : {})}
    />
  );
  return (
    <div className="preview-item" data-mode={mode}>
      <div className="preview-toolbar" role="toolbar" aria-label={t('preview.toolbar')}>
        <ModeSwitch itemId={item.id} mode={mode} />
      </div>
      <div className="preview-item__body">
        {mode !== 'preview' && <div className="preview-item__source">{editor}</div>}
        {mode !== 'source' && (
          <div className="preview-item__rendered">
            <RenderedMarkdown
              workspace={workspace}
              path={path}
              {...(mode === 'split' && syncLine !== undefined ? { syncLine } : {})}
            />
          </div>
        )}
      </div>
    </div>
  );
}
