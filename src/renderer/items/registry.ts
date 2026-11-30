/**
 * Item-type registry: how each pane item type is titled, rendered and closed. Each type lives in
 * its feature folder and is registered with one line in ./index.ts, so parallel tracks only add
 * their own file and that line.
 */
import type { ComponentType, LazyExoticComponent } from 'react';
import type { ItemType, PaneItem, PaneItemOf } from '@shared/items';
import type { Workspace } from '@shared/state/schema';
import type { IconName } from '../components/Icon';

export interface ItemViewProps<K extends ItemType> {
  readonly item: PaneItemOf<K>;
  readonly workspace: Workspace;
  readonly tabId: string;
  readonly paneId: string;
  /** Rendered on screen right now (active item of a visible pane in the active tab). */
  readonly visible: boolean;
  /** The pane holding this item is the tab's active pane. */
  readonly focused: boolean;
}

export interface ItemTypeDefinition<K extends ItemType> {
  readonly type: K;
  readonly icon: IconName;
  /** Hook: display title (may subscribe to stores, e.g. terminal session info). */
  readonly useTitle: (item: PaneItemOf<K>) => string;
  /** Transient "preview" items render their title in italics. */
  readonly isPreview?: (item: PaneItemOf<K>) => boolean;
  /** Hook: the item has unsaved changes (a dot next to its title). */
  readonly useModified?: (item: PaneItemOf<K>) => boolean;
  readonly component:
    ComponentType<ItemViewProps<K>> | LazyExoticComponent<ComponentType<ItemViewProps<K>>>;
  /**
   * Called before the item is removed. Return false to keep it (e.g. user cancelled a confirm).
   * `force` skips confirmations (closing because the process exited).
   */
  readonly beforeClose?: (item: PaneItemOf<K>, force: boolean) => Promise<boolean>;
  /**
   * Called after the item was removed from the layout (release resources, end sessions) — and
   * with its old props after a preview item was given another file (`workbench/open.ts`).
   */
  readonly onClosed?: (item: PaneItemOf<K>) => void;
  /** Controls of the item in its pane header (e.g. a Markdown file's Source / Preview switch). */
  readonly HeaderControls?: ComponentType<{ readonly item: PaneItemOf<K> }>;
}

type Registry = { [K in ItemType]?: ItemTypeDefinition<K> };
const registry: Registry = {};

export function registerItemType<K extends ItemType>(definition: ItemTypeDefinition<K>): void {
  (registry as Record<K, ItemTypeDefinition<K>>)[definition.type] = definition;
}

/**
 * The definition responsible for an item. TypeScript cannot correlate a union item with the
 * matching generic definition, so the type parameter is erased here, in this one place: the
 * registry guarantees `registry[item.type]` handles items of exactly that type.
 */
export function definitionFor(item: PaneItem): ItemTypeDefinition<ItemType> {
  const definition = registry[item.type] as ItemTypeDefinition<ItemType> | undefined;
  if (!definition) throw new Error(`item type "${item.type}" is not registered`);
  return definition;
}
