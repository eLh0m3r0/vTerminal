import { useSyncExternalStore } from 'react';
import { Region } from '../components/Region';
import { AttentionPopover, closeAttention, useAttention } from '../features/agents/AttentionList';
import { PaneArea } from '../features/panes/PaneArea';
import { CommandPaletteHost } from '../features/palette/CommandPaletteHost';
import { closePalette, usePalette } from '../features/palette/state';
import { closeQuickOpen, useQuickOpen } from '../features/quickopen/state';
import { closeAddSshDialog, useSsh } from '../features/ssh/store';
import { RightSidebar } from '../features/explorer/RightSidebar';
import { Toasts } from '../features/notices/Toasts';
import { AddSshDialogHost } from '../features/ssh/AddSshDialogHost';
import { SettingsHost } from '../features/settings/SettingsHost';
import { QuickOpenHost } from '../features/quickopen/QuickOpenHost';
import { StatusBar } from '../features/statusbar/StatusBar';
import { TabBar } from '../features/tabs/TabBar';
import { TitleStrip } from '../features/tabs/TitleStrip';
import { useTabBarShown } from '../features/tabs/tabBarShown';
import { LeftSidebar } from '../features/workspaces/LeftSidebar';
import { useSettings } from '../store/settings';
import { closeSettings, useUi } from '../store/ui';
import { useWorkspaces } from '../store/workspace';
import { SidebarOverlay } from './SidebarOverlay';
import { narrowLeft, narrowRight } from './layoutQueries';
import './app.css';

function useMedia(query: MediaQueryList): boolean {
  return useSyncExternalStore(
    (onChange) => {
      query.addEventListener('change', onChange);
      return () => {
        query.removeEventListener('change', onChange);
      };
    },
    () => query.matches,
  );
}

/** Which element sits under the macOS traffic lights (it reserves room for them). */
function trafficLights(
  swapped: boolean,
  rail: boolean,
  showRight: boolean,
  fullscreen: boolean,
): string {
  if (fullscreen) return 'none';
  if (!swapped) return rail ? 'tab-bar' : 'sidebar';
  return showRight ? 'explorer' : 'tab-bar-full';
}

// What a failed region waits for to try again: its content changed, or its overlay was opened
// (or closed) again.
const useWorkspaceList = (): unknown => useWorkspaces((state) => state.workspaces);
const useToastList = (): unknown => useUi((state) => state.toasts);
const useQuickOpenRequest = (): unknown =>
  useQuickOpen((state) => (state.open ? state.request : -1));
const usePaletteMode = (): unknown => usePalette((state) => state.mode);
const useSshDialog = (): unknown => useSsh((state) => state.dialogOpen);
const useAttentionOpen = (): unknown => useAttention((state) => state.open);
const useSettingsOpen = (): unknown => useUi((state) => state.settings !== false);

export function App(): React.JSX.Element {
  const leftCollapsed = useWorkspaces((state) => state.leftSidebar.collapsed);
  const rightVisible = useWorkspaces((state) => state.rightSidebar.visible);
  const statusBar = useSettings((state) => state.values['statusBar.visible']);
  const tabBarPosition = useSettings((state) => state.values['appearance.tabBarPosition']);
  const swapped = useSettings((state) => state.values['appearance.workspacesSide'] === 'right');
  const fullscreen = useUi((state) => state.fullscreen);
  const overlay = useUi((state) => state.sidebarOverlay);
  const leftNarrow = useMedia(narrowLeft);
  const rightNarrow = useMedia(narrowRight);
  const rail = leftCollapsed || leftNarrow;
  const showRight = rightVisible && !rightNarrow;
  const showTabBar = useTabBarShown();
  const tabBarAtTop = showTabBar && tabBarPosition === 'top';
  return (
    <div
      className="app"
      data-fullscreen={fullscreen ? 'true' : 'false'}
      data-traffic-lights={trafficLights(swapped, rail, showRight, fullscreen)}
      data-workspaces-side={swapped ? 'right' : 'left'}
      data-tab-bar={showTabBar ? tabBarPosition : 'hidden'}
    >
      <div className="app__body">
        <Region name="workspaces sidebar">
          <LeftSidebar rail={rail} />
        </Region>
        <div className="app__main">
          <Region name="tab bar" quiet useResetKey={useWorkspaceList}>
            {tabBarAtTop ? <TabBar /> : <TitleStrip />}
          </Region>
          <Region name="pane area">
            <PaneArea />
          </Region>
          {showTabBar && !tabBarAtTop && (
            <Region name="tab bar" quiet useResetKey={useWorkspaceList}>
              <TabBar />
            </Region>
          )}
          <Region
            name="toasts"
            quiet
            useResetKey={useToastList}
            onDismiss={() => {
              useUi.setState({ toasts: [] });
            }}
          >
            <Toasts />
          </Region>
        </div>
        {showRight && (
          <Region name="explorer sidebar">
            <RightSidebar />
          </Region>
        )}
        {overlay === 'left' && rail && (
          <SidebarOverlay side="left">
            <Region name="workspaces sidebar">
              <LeftSidebar rail={false} />
            </Region>
          </SidebarOverlay>
        )}
        {overlay === 'right' && !showRight && (
          <SidebarOverlay side="right">
            <Region name="explorer sidebar">
              <RightSidebar />
            </Region>
          </SidebarOverlay>
        )}
      </div>
      {statusBar && (
        <Region name="status bar" quiet useResetKey={useWorkspaceList}>
          <StatusBar />
        </Region>
      )}
      <Region name="settings" overlay useResetKey={useSettingsOpen} onDismiss={closeSettings}>
        <SettingsHost />
      </Region>
      <Region name="SSH dialog" overlay useResetKey={useSshDialog} onDismiss={closeAddSshDialog}>
        <AddSshDialogHost />
      </Region>
      <Region
        name="quick open"
        overlay
        useResetKey={useQuickOpenRequest}
        onDismiss={closeQuickOpen}
      >
        <QuickOpenHost />
      </Region>
      <Region
        name="attention list"
        overlay
        useResetKey={useAttentionOpen}
        onDismiss={closeAttention}
      >
        <AttentionPopover />
      </Region>
      <Region
        name="command palette"
        overlay
        useResetKey={usePaletteMode}
        onDismiss={() => {
          void closePalette();
        }}
      >
        <CommandPaletteHost />
      </Region>
    </div>
  );
}
