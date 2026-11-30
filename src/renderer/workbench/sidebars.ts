/**
 * Showing and hiding the sidebars. An explicit toggle always wins over the automatic collapse of
 * narrow windows (SPEC §3): while the window is too narrow for a sidebar in the layout, toggling
 * it shows the sidebar as an overlay above the pane area instead (Escape, a click outside or the
 * toggle again closes it). When the window grows wide enough the overlay becomes the regular,
 * persisted sidebar again.
 */
import { narrowLeft, narrowRight } from '../app/layoutQueries';
import { setSidebarOverlay, useUi } from '../store/ui';
import { setLeftSidebar, setRightSidebar, useWorkspaces } from '../store/workspace';

const overlay = (): 'left' | 'right' | null => useUi.getState().sidebarOverlay;

export function toggleLeftSidebar(): void {
  if (narrowLeft.matches) {
    setSidebarOverlay(overlay() === 'left' ? null : 'left');
    return;
  }
  setLeftSidebar({ collapsed: !useWorkspaces.getState().leftSidebar.collapsed });
}

/** Makes the workspaces sidebar (not the icon rail) visible. */
export function showLeftSidebar(): void {
  if (narrowLeft.matches) setSidebarOverlay('left');
  else if (useWorkspaces.getState().leftSidebar.collapsed) setLeftSidebar({ collapsed: false });
}

export function toggleRightSidebar(): void {
  if (narrowRight.matches) {
    setSidebarOverlay(overlay() === 'right' ? null : 'right');
    return;
  }
  setRightSidebar({ visible: !useWorkspaces.getState().rightSidebar.visible });
}

export function showRightSidebar(): void {
  if (narrowRight.matches) setSidebarOverlay('right');
  else if (!useWorkspaces.getState().rightSidebar.visible) setRightSidebar({ visible: true });
}

export function hideRightSidebar(): void {
  if (overlay() === 'right') setSidebarOverlay(null);
  else setRightSidebar({ visible: false });
}

/** An overlay whose window became wide enough turns into the regular sidebar. */
export function installSidebarOverlays(): void {
  narrowLeft.addEventListener('change', () => {
    if (narrowLeft.matches || overlay() !== 'left') return;
    setSidebarOverlay(null);
    setLeftSidebar({ collapsed: false });
  });
  narrowRight.addEventListener('change', () => {
    if (narrowRight.matches || overlay() !== 'right') return;
    setSidebarOverlay(null);
    setRightSidebar({ visible: true });
  });
}
