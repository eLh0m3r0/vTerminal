import type { PaneItemOf } from '@shared/items';
import { createElement } from 'react';
import { immediateLazy } from '../../workbench/chunks';
import { t } from '../../i18n';
import type { ItemTypeDefinition } from '../../items/registry';
import { locateItem } from '../../store/workspace';
import { basename } from '../../workbench/paths';
import { ItemMessage } from './ItemMessage';
import { MarkdownViewSwitch } from './markdownMode';
import { confirmCloseDocumentItem, documentItemClosed } from './runtime';
import { useDocuments, keyFor } from './store';

/** Whether the document an item shows has unsaved changes (title dot). */
export function useItemModified(item: PaneItemOf<'editor' | 'preview'>): boolean {
  const workspaceId = locateItem(item.id)?.workspace.id;
  return useDocuments((state) => {
    if (workspaceId === undefined) return false;
    const key = keyFor(workspaceId, item.props.path, state);
    return key !== null && (state.docs[key]?.dirty ?? false);
  });
}

/**
 * The view and CodeMirror live in their own chunk (fetched when the window is idle). Until it is
 * there, a just-opened file shows "Opening …" in the very frame its item appears.
 */
export const editorView = immediateLazy(
  () => import('./EditorView'),
  'editor view',
  ({ item }) =>
    createElement(ItemMessage, {
      icon: 'file',
      busy: true,
      title: t('editor.loading', { name: basename(item.props.path) }),
    }),
);

/** Text editor (track M2b). */
export const editorItemType: ItemTypeDefinition<'editor'> = {
  type: 'editor',
  icon: 'file',
  useTitle: (item) => basename(item.props.path),
  isPreview: (item) => item.props.preview,
  useModified: useItemModified,
  component: editorView,
  beforeClose: (item) => confirmCloseDocumentItem(item),
  onClosed: documentItemClosed,
  HeaderControls: MarkdownViewSwitch,
};
