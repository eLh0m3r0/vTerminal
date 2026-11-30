/**
 * Moving the keyboard between the three regions of the window: the workspaces sidebar, the pane
 * area and the explorer (View › Focus …, Escape in a sidebar).
 */
import { findPane } from '@shared/layout';
import { registerCommandHandlers } from '../commands/registry';
import { findController } from '../features/terminal/registry';
import { setSidebarOverlay, useUi } from '../store/ui';
import { activeTab } from '../store/workspace';
import { showLeftSidebar } from './sidebars';

const FOCUSABLE =
  'input:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Puts the keyboard into the active pane of the active tab (its terminal, editor or view). */
export function focusActivePane(): void {
  if (useUi.getState().sidebarOverlay !== null) setSidebarOverlay(null);
  const location = activeTab();
  if (!location) return;
  const pane = findPane(location.tab.layout, location.tab.activePaneId);
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  if (!pane) return;
  if (item?.type === 'terminal') {
    const controller = findController(item.props.sessionId);
    if (controller) {
      controller.focus();
      return;
    }
  }
  const element = document.querySelector<HTMLElement>(`[data-pane="${pane.id}"]`);
  const body = element?.querySelector<HTMLElement>('.pane__body');
  const target =
    body?.querySelector<HTMLElement>('.cm-content') ??
    body?.querySelector<HTMLElement>(FOCUSABLE) ??
    element;
  target?.focus({ preventScroll: true });
}

/** Shows the workspaces sidebar and focuses its active row (the selected tab or workspace). */
export function focusWorkspacesSidebar(): void {
  showLeftSidebar();
  // The sidebar may only now be rendered (it was the rail or hidden).
  window.requestAnimationFrame(() => {
    const tree = document.querySelector<HTMLElement>('[data-workspaces-tree]');
    const row =
      tree?.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"]') ??
      tree?.querySelector<HTMLElement>('[role="treeitem"]');
    (row ?? tree)?.focus();
  });
}

export function installFocusCommands(): void {
  registerCommandHandlers({
    'view.focusWorkspaces': focusWorkspacesSidebar,
    'view.focusActivePane': focusActivePane,
  });
}
