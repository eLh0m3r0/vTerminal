import { useT } from '../../i18n';
import { retryableLazy } from '../../workbench/chunks';
import type { ItemTypeDefinition } from '../../items/registry';
import { basename } from '../../workbench/paths';
import { documentItemClosed } from '../editor/runtime';

/** Working tree vs HEAD, or buffer vs disk (track M2b); the view is lazily loaded. */
export const diffItemType: ItemTypeDefinition<'diff'> = {
  type: 'diff',
  icon: 'diff',
  useTitle: (item) =>
    useT()(item.props.against === 'disk' ? 'diff.title.disk' : 'diff.title.head', {
      name: basename(item.props.path),
    }),
  component: retryableLazy(() => import('./DiffView'), 'diff view'),
  onClosed: documentItemClosed,
};
