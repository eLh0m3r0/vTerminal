import { Suspense } from 'react';
import { retryableLazy } from '../../workbench/chunks';
import type { Workspace } from '@shared/state/schema';
import { useT } from '../../i18n';
import { ItemMessage } from '../editor/ItemMessage';
import { ImageView } from './ImageView';

const PdfView = retryableLazy(
  () => import('./PdfView').then((module) => ({ default: module.PdfView })),
  'PDF view',
);

export interface MediaViewProps {
  readonly itemId: string;
  readonly workspace: Workspace;
  readonly path: string;
  readonly kind: 'image' | 'pdf';
  readonly onEditSource?: () => void;
}

/** Images and PDFs, shown by editor and preview items alike (pdf.js is its own lazy chunk). */
export default function MediaView({
  workspace,
  path,
  kind,
  onEditSource,
}: MediaViewProps): React.JSX.Element {
  const t = useT();
  if (kind === 'image') {
    return (
      <ImageView workspace={workspace} path={path} {...(onEditSource ? { onEditSource } : {})} />
    );
  }
  return (
    <Suspense fallback={<ItemMessage icon="preview" busy title={t('preview.pdf.loading')} />}>
      <PdfView workspace={workspace} path={path} />
    </Suspense>
  );
}
