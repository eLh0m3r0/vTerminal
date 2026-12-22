import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles/tokens.css';
import './styles/base.css';
import { useAppInfoStore, userHome } from './app/appInfo';
import { App } from './app/App';
import { WindowBoundary } from './components/Region';
import { preloadWhenIdle } from './components/deferred';
import { commandPaletteChunk } from './features/palette/CommandPaletteHost';
import { quickOpenChunk } from './features/quickopen/QuickOpenHost';
import { remoteExitChunk } from './features/ssh/remoteExitChunk';
import { registerCoreCommandHandlers } from './commands/handlers';
import { installKeyboard } from './commands/registry';
import { installSsh } from './features/ssh';
import { installEditorRuntime } from './features/editor/runtime';
import { installExplorer } from './features/explorer/runtime';
import { installAgents } from './features/agents';
import { installPalette } from './features/palette';
import { installSettingsCommands } from './features/settings/commands';
import { installSavedCommands } from './features/savedCommands';
import { installTerminalFind } from './features/terminal/find';
import { installTerminalMenu } from './features/terminal/menu';
import { installTerminalRuntime, terminalEngine } from './features/terminal/registry';
import { installLanguageSync } from './i18n/language';
import { bridge, call, errorMessage } from './ipc';
import { registerItemTypes } from './items';
import { markSeen } from './store/sessions';
import {
  applySettingsSnapshot,
  loadCatalogsFor,
  setSystemDark,
  setSystemLanguages,
} from './store/settings';
import { pushToast, setFullscreen } from './store/ui';
import { activeTab, hydrateWorkspaces, terminalItems, useWorkspaces } from './store/workspace';
import { installAppearanceSync } from './theme/appearance';
import { installThemeSync } from './theme/applyTheme';
import { closeItem, openFolderAsWorkspace } from './workbench/actions';
import { installFindCommands } from './workbench/find';
import { installFocusCommands } from './workbench/focus';
import { installUiZoom } from './workbench/uiZoom';
import { installLooseTerminals } from './workbench/looseTerminals';
import { installContextMenuCommands } from './workbench/contextMenus';
import { installSidebarOverlays } from './workbench/sidebars';
import { openFile } from './workbench/open';
import { recoverOrphanedSessions } from './workbench/recovery';
import { logWarning } from './workbench/report';
import { errorDetail, noticeToast, userMessage } from './workbench/errors';

/** Clears unread/bell marks of the terminals in the tab the user is looking at. */
function installSeenTracking(): void {
  const update = (): void => {
    const location = activeTab();
    if (!location) return;
    markSeen(
      terminalItems(location.tab).flatMap((item) =>
        item.type === 'terminal' ? [item.props.sessionId] : [],
      ),
    );
  };
  update();
  useWorkspaces.subscribe((state, previous) => {
    if (
      state.activeWorkspaceId !== previous.activeWorkspaceId ||
      state.workspaces !== previous.workspaces
    )
      update();
  });
}

async function boot(): Promise<void> {
  // xterm.js is a chunk of its own (index.html preloads it): evaluated while main answers the
  // calls below, it is ready by the time the first terminal renders.
  void terminalEngine.load();
  registerItemTypes();
  registerCoreCommandHandlers();
  installFindCommands();
  installFocusCommands();
  installUiZoom();
  installLooseTerminals();
  installContextMenuCommands();
  installTerminalMenu();
  installSidebarOverlays();
  installTerminalFind();
  installPalette();
  installSettingsCommands();
  installSavedCommands();
  const [info, settings, state, notices] = await Promise.all([
    call(bridge.app.getInfo()),
    call(bridge.settings.get()),
    call(bridge.state.load()),
    call(bridge.app.takeNotices()),
  ]);
  useAppInfoStore.setState(info);
  // The first paint already uses the right language and theme (their chunks load on demand).
  await loadCatalogsFor(settings.values, info.systemLanguages);
  setSystemLanguages(info.systemLanguages);
  setSystemDark(info.darkAppearance);
  applySettingsSnapshot(settings);
  setFullscreen(info.fullscreen);
  hydrateWorkspaces(state);

  installThemeSync();
  installAppearanceSync();
  installLanguageSync();
  installKeyboard();
  installTerminalRuntime({
    openPath: (_itemId, path, line, column) => {
      openFile({
        path,
        ...(line !== undefined ? { line } : {}),
        ...(column !== undefined ? { column } : {}),
      });
    },
    closeItem: (itemId) => {
      void closeItem(itemId, true);
    },
    home: userHome,
  });
  installSeenTracking();
  installSsh();
  installEditorRuntime();
  installExplorer();
  installAgents();

  bridge.settings.on('changed', applySettingsSnapshot);
  bridge.app.on('notice', (notice) => {
    pushToast(noticeToast(notice));
  });
  for (const notice of notices) pushToast(noticeToast(notice));
  bridge.app.on('fullscreen', setFullscreen);
  bridge.app.on('appearance', setSystemDark);
  bridge.workspaces.on('openFolder', (path) => {
    void openFolderAsWorkspace(path);
  });
  for (const path of await call(bridge.workspaces.takePendingFolders()))
    await openFolderAsWorkspace(path);

  const root = document.getElementById('root');
  if (!root) throw new Error('missing #root');
  createRoot(root).render(
    <StrictMode>
      <WindowBoundary>
        <App />
      </WindowBoundary>
    </StrictMode>,
  );
  // Keyboard overlays open without waiting for their chunk.
  preloadWhenIdle(commandPaletteChunk, quickOpenChunk, remoteExitChunk);

  // Sessions that no layout references (a crash before the layout was saved, a layout that
  // could not be loaded) would run invisibly; they are shown, never ended behind the user's back.
  recoverOrphanedSessions().catch((error: unknown) => {
    logWarning('looking for sessions that no layout shows failed', error);
  });
}

boot().catch((error: unknown) => {
  bridge.app.log('error', `renderer failed to start: ${errorMessage(error)}`);
  pushToast({ level: 'error', text: userMessage(error), detail: errorDetail(error) });
});
