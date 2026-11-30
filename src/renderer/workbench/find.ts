/**
 * Edit › Find / Find Next / Find Previous / Replace: one set of commands, routed to whatever the
 * user is looking at. The explorer's filter wins while the explorer has the keyboard; otherwise
 * the active item of the active pane decides (terminal find bar, editor search panel, the search
 * item's query, the settings search). Item types register their handler once at startup.
 */
import type { ItemType, PaneItem } from '@shared/items';
import { findPane } from '@shared/layout';
import { registerCommandHandlers } from '../commands/registry';
import { activeTab } from '../store/workspace';

export type FindAction = 'find' | 'next' | 'previous' | 'replace';

export interface FindRequest {
  readonly action: FindAction;
  readonly item: PaneItem;
  readonly paneId: string;
}

type FindHandler = (request: FindRequest) => void | Promise<void>;

const handlers = new Map<ItemType, FindHandler>();
let explorerHandler: (() => void) | null = null;

export function registerFindHandler(type: ItemType, handler: FindHandler): void {
  handlers.set(type, handler);
}

/** The explorer's filter field takes ⌘F while the explorer has the keyboard focus. */
export function registerExplorerFind(handler: () => void): void {
  explorerHandler = handler;
}

/** Focuses the first element matching `selector` inside the pane (search fields of items). */
export function focusInPane(paneId: string, selector: string): void {
  const field = document.querySelector<HTMLInputElement>(`[data-pane="${paneId}"] ${selector}`);
  field?.focus();
  field?.select();
}

function run(action: FindAction): void | Promise<void> {
  const focused = document.activeElement;
  if (explorerHandler && focused instanceof Element && focused.closest('[data-explorer]')) {
    if (action === 'find') explorerHandler();
    return;
  }
  const location = activeTab();
  if (!location) return;
  const pane = findPane(location.tab.layout, location.tab.activePaneId);
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  if (!pane || !item) return;
  return handlers.get(item.type)?.({ action, item, paneId: pane.id });
}

export function installFindCommands(): void {
  registerCommandHandlers({
    'edit.find': () => run('find'),
    'edit.findNext': () => run('next'),
    'edit.findPrevious': () => run('previous'),
    'edit.replace': () => run('replace'),
  });
}
