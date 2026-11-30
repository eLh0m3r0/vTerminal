import { useSettings } from '../../store/settings';
import { activeWorkspace, useWorkspaces } from '../../store/workspace';

/** Whether the tab bar is on screen (top or bottom), per Settings › Appearance › Tab bar. */
export function useTabBarShown(): boolean {
  const visibility = useSettings((state) => state.values['appearance.tabBarVisibility']);
  const tabCount = useWorkspaces((state) => activeWorkspace(state)?.tabs.length ?? 0);
  return visibility === 'always' || (visibility === 'multiple' && tabCount > 1);
}

/**
 * A pane needs no header of its own when it is the only pane of its tab and shows one item: the
 * tab above already names it, and its controls sit at the end of the tab bar (docs/DESIGN.md ›
 * Pane headers). A split, several items, a zoomed pane, the hidden tab bar or the "always"
 * setting keep the header.
 */
export function paneHeaderHidden(options: {
  readonly mode: 'standard' | 'compact' | 'auto';
  readonly tabBarShown: boolean;
  readonly panes: number;
  readonly items: number;
  readonly zoomed: boolean;
}): boolean {
  return (
    options.mode === 'auto' &&
    options.tabBarShown &&
    options.panes === 1 &&
    options.items <= 1 &&
    !options.zoomed
  );
}
