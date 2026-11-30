import { useT } from '../../i18n';
import { retryableLazy } from '../../workbench/chunks';
import type { ItemTypeDefinition } from '../../items/registry';

/** Workspace search (track M2b); the view is lazily loaded. */
export const searchItemType: ItemTypeDefinition<'search'> = {
  type: 'search',
  icon: 'search',
  useTitle: (item) => {
    const t = useT();
    return item.props.query
      ? `${t('items.search.title')}: ${item.props.query}`
      : t('items.search.title');
  },
  component: retryableLazy(() => import('./SearchView'), 'search view'),
  onClosed: (item) => {
    // The results live in the lazy chunk; only release them if it was ever loaded.
    void import('./session').then(({ disposeSearchSession }) => {
      disposeSearchSession(item.id);
    });
  },
};
