/** Opening / focusing the workspace search item (⇧⌘F). Always loaded; the view is lazy. */
import { create } from 'zustand';
import { SEARCH_LIMITS } from '@shared/items/search';
import { clipText } from '@shared/state/schema';
import { newId, replaceItemProps } from '../../store/workspace';
import { openItem } from '../../workbench/open';
import { expectTypeahead } from '../../workbench/typeahead';

/** Focus requests per search item id (the view focuses its input when the counter changes). */
export const useSearchFocus = create<Readonly<Record<string, number>>>(() => ({}));

export function openSearchItem(selection: string): void {
  const prefill = clipText(selection, SEARCH_LIMITS.query);
  const itemId = openItem({ id: newId(), type: 'search', props: { query: prefill } });
  if (itemId === null) return;
  if (prefill !== '') {
    replaceItemProps(itemId, (current) =>
      current.type === 'search'
        ? { ...current, props: { ...current.props, query: prefill } }
        : current,
    );
  }
  // The search view may still be loading: keep what is typed meanwhile (QA Q2).
  expectTypeahead();
  useSearchFocus.setState((state) => ({ [itemId]: (state[itemId] ?? 0) + 1 }));
}
