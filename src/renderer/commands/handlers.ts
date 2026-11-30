/** Run handlers for every renderer-scope command of M1. */
import { findPane } from '@shared/layout';
import { bridge, call } from '../ipc';
import { findController } from '../features/terminal/registry';
import type { TerminalController } from '../features/terminal/controller';
import { useSettings } from '../store/settings';
import { closeFind } from '../store/ui';
import {
  activeTab,
  activeWorkspace,
  changeTerminalZoom,
  cycleItem,
  cycleTab,
  cycleWorkspace,
  equalizeAll,
  focusNeighbourPane,
  resizeActivePane,
  selectTab,
  selectWorkspace,
  toggleZoom,
  useWorkspaces,
} from '../store/workspace';
import {
  closeActiveItem,
  closePane,
  closeTab,
  closeWorkspace,
  duplicateTab,
  newTab,
  openFolderAsWorkspace,
  renameActiveTab,
  renameActiveWorkspace,
  revealWorkspace,
  splitActivePane,
} from '../workbench/actions';
import { openSettings } from '../workbench/open';
import { toggleLeftSidebar, toggleRightSidebar } from '../workbench/sidebars';
import { reportError } from '../workbench/report';
import { pasteIntoTerminal } from '../features/terminal/paste';
import { registerCommandHandlers, type CommandHandler } from './registry';
import { userMessage } from '../workbench/errors';

interface ActiveTerminal {
  readonly itemId: string;
  readonly controller: TerminalController;
}

function activeTerminal(): ActiveTerminal | null {
  const location = activeTab();
  if (!location) return null;
  const pane = findPane(location.tab.layout, location.tab.activePaneId);
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  if (item?.type !== 'terminal') return null;
  const controller = findController(item.props.sessionId);
  return controller ? { itemId: item.id, controller } : null;
}

function withTerminal(fn: (terminal: ActiveTerminal) => void | Promise<void>): CommandHandler {
  return () => {
    const terminal = activeTerminal();
    return terminal ? fn(terminal) : undefined;
  };
}

async function pasteInto({ controller }: ActiveTerminal): Promise<void> {
  let text: string;
  try {
    text = await call(bridge.system.readClipboard());
  } catch (error) {
    reportError('notices.openFailed', { target: 'clipboard', message: userMessage(error) }, error);
    return;
  }
  await pasteIntoTerminal(controller, text);
}

const gotoTab =
  (index: number): CommandHandler =>
  () => {
    const tab = activeWorkspace()?.tabs[index];
    if (tab) selectTab(tab.id);
  };

const gotoWorkspace =
  (index: number): CommandHandler =>
  () => {
    const workspace = useWorkspaces.getState().workspaces[index];
    if (workspace) selectWorkspace(workspace.id);
  };

export function registerCoreCommandHandlers(): void {
  registerCommandHandlers({
    'app.openSettings': openSettings,
    'workspace.openFolder': async () => {
      await openFolderAsWorkspace();
    },
    'workspace.rename': renameActiveWorkspace,
    'workspace.revealInFinder': () => {
      const workspace = activeWorkspace();
      if (workspace) revealWorkspace(workspace.id);
    },
    'workspace.close': () => {
      const workspace = activeWorkspace();
      return workspace ? closeWorkspace(workspace.id) : undefined;
    },
    'workspace.next': () => {
      cycleWorkspace(1);
    },
    'workspace.previous': () => {
      cycleWorkspace(-1);
    },
    ...Object.fromEntries(
      Array.from({ length: 9 }, (_, i) => [`workspace.goto${i + 1}`, gotoWorkspace(i)]),
    ),
    'tab.new': () => {
      newTab();
    },
    'tab.duplicate': () => {
      const location = activeTab();
      if (location) duplicateTab(location.tab.id);
    },
    'tab.rename': renameActiveTab,
    'tab.close': () => {
      const location = activeTab();
      return location ? closeTab(location.tab.id) : undefined;
    },
    'tab.next': () => {
      cycleTab(1);
    },
    'tab.previous': () => {
      cycleTab(-1);
    },
    ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`tab.goto${i + 1}`, gotoTab(i)])),
    'pane.splitRight': () => {
      splitActivePane('right');
    },
    'pane.splitDown': () => {
      splitActivePane('bottom');
    },
    'item.close': closeActiveItem,
    'pane.close': () => {
      const location = activeTab();
      return location ? closePane(location.tab.id, location.tab.activePaneId) : undefined;
    },
    'pane.toggleZoom': () => {
      const location = activeTab();
      if (location) toggleZoom(location.tab.id);
    },
    'item.next': () => {
      cycleItem(1);
    },
    'item.previous': () => {
      cycleItem(-1);
    },
    'pane.focusLeft': () => {
      focusNeighbourPane('left');
    },
    'pane.focusRight': () => {
      focusNeighbourPane('right');
    },
    'pane.focusUp': () => {
      focusNeighbourPane('up');
    },
    'pane.focusDown': () => {
      focusNeighbourPane('down');
    },
    'pane.resizeLeft': () => {
      resizeActivePane('left');
    },
    'pane.resizeRight': () => {
      resizeActivePane('right');
    },
    'pane.resizeUp': () => {
      resizeActivePane('up');
    },
    'pane.resizeDown': () => {
      resizeActivePane('down');
    },
    'pane.equalize': () => {
      const location = activeTab();
      if (location) equalizeAll(location.tab.id);
    },
    'terminal.copy': withTerminal(({ controller }) => {
      controller.copySelection();
    }),
    'terminal.paste': withTerminal(pasteInto),
    'terminal.selectAll': withTerminal(({ controller }) => {
      controller.selectAll();
    }),
    'terminal.clear': withTerminal(({ itemId, controller }) => {
      closeFind(itemId);
      controller.clear();
    }),
    'terminal.previousPrompt': withTerminal(({ controller }) => {
      controller.scrollToPrompt('previous');
    }),
    'terminal.nextPrompt': withTerminal(({ controller }) => {
      controller.scrollToPrompt('next');
    }),
    'terminal.restart': withTerminal(({ controller }) => {
      controller.restart();
    }),
    'view.toggleLeftSidebar': toggleLeftSidebar,
    'view.toggleRightSidebar': toggleRightSidebar,
    'view.toggleColorScheme': () => {
      const next = useSettings.getState().theme.kind === 'dark' ? 'light' : 'dark';
      call(bridge.settings.set('appearance.colorScheme', next)).catch((error: unknown) => {
        reportError(
          'notices.saveFailed',
          { file: 'settings.json', message: userMessage(error) },
          error,
        );
      });
    },
    'view.toggleStatusBar': () => {
      const visible = useSettings.getState().values['statusBar.visible'];
      call(bridge.settings.set('statusBar.visible', !visible)).catch((error: unknown) => {
        reportError(
          'notices.saveFailed',
          { file: 'settings.json', message: userMessage(error) },
          error,
        );
      });
    },
    'view.zoomIn': () => {
      changeTerminalZoom(1);
    },
    'view.zoomOut': () => {
      changeTerminalZoom(-1);
    },
    'view.zoomReset': () => {
      changeTerminalZoom('reset');
    },
  });
}
