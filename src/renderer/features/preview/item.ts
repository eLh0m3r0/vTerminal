import { useT } from '../../i18n';
import { retryableLazy } from '../../workbench/chunks';
import type { ItemTypeDefinition } from '../../items/registry';
import { basename } from '../../workbench/paths';
import { useItemModified } from '../editor/item';
import { confirmCloseDocumentItem, documentItemClosed } from '../editor/runtime';

/** Markdown / image / PDF preview (track M2b); the view is lazily loaded. */
export const previewItemType: ItemTypeDefinition<'preview'> = {
  type: 'preview',
  icon: 'preview',
  useTitle: (item) => useT()('preview.titleSuffix', { name: basename(item.props.path) }),
  useModified: useItemModified,
  component: retryableLazy(() => import('./PreviewView'), 'preview view'),
  beforeClose: (item) => confirmCloseDocumentItem(item),
  onClosed: documentItemClosed,
};
