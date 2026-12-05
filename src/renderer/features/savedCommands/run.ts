/**
 * Running a saved command (SPEC §4.2), loaded on the first launch (./index): a new tab or split
 * whose session starts with the command, or the command typed into the terminal in front; the
 * new-tab button's menu; and what Restart of a saved command's terminal runs.
 */
import type { PaneItemOf } from '@shared/items';
import { createLayout, findPane } from '@shared/layout';
import { inScope, MAX_COMMAND_LENGTH, type SavedCommand } from '@shared/savedCommands/model';
import { launchPlan } from '@shared/savedCommands/plan';
import { userHome } from '../../app/appInfo';
import { t } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSessions } from '../../store/sessions';
import { useSettings } from '../../store/settings';
import { pushToast } from '../../store/ui';
import {
  activeTab,
  activeWorkspace,
  addLooseTerminal,
  addTab,
  flushState,
  locateItem,
  newId,
  newTerminalItem,
  replaceItemProps,
  splitWith,
  type Tab,
} from '../../store/workspace';
import { focusActivePane } from '../../workbench/focus';
import { openSettings } from '../../workbench/open';
import type { SessionLaunch } from '../terminal/controller';
import { findController } from '../terminal/registry';
import { useSavedCommandsUi } from '.';
import { registerPendingRun } from './sessionRuns';

/** The terminal in front, when its process still runs (a saved command may type into it). */
function activeTerminalController(): ReturnType<typeof findController> {
  const location = activeTab();
  const pane = location ? findPane(location.tab.layout, location.tab.activePaneId) : null;
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  if (item?.type !== 'terminal') return undefined;
  if (useSessions.getState().infos[item.props.sessionId]?.status === 'exited') return undefined;
  return findController(item.props.sessionId);
}

/** Settings › Saved Commands with a new command (the active terminal's selection as its text). */
export function saveNewCommand(): void {
  const selection = activeTerminalController()?.selection.trim() ?? '';
  useSavedCommandsUi.setState({
    pending: { command: selection.length <= MAX_COMMAND_LENGTH ? selection : '' },
  });
  openSettings('savedCommands');
}

/** Runs a saved command where it says (a new tab, a split, or typed into the active terminal). */
export async function runSavedCommand(command: SavedCommand): Promise<void> {
  const controller = activeTerminalController();
  const location = activeTab();
  const plan = launchPlan(command, {
    workspace: activeWorkspace(),
    activeTerminal: controller !== undefined,
    hasTab: location !== null,
    home: userHome(),
  });
  if (plan.kind === 'type') {
    controller?.type(plan.text);
    controller?.focus();
    return;
  }
  if (plan.mustExist) {
    const folder = await call(bridge.workspaces.inspectFolder(plan.cwd)).catch(() => null);
    if (!folder?.isDirectory) {
      pushToast({
        level: 'warning',
        key: 'savedCommands.folderMissing',
        params: { path: plan.cwd, name: command.name.trim() },
      });
      return;
    }
  }
  const item = newTerminalItem(plan.cwd);
  if (item.type !== 'terminal') return;
  const terminal = {
    ...item,
    props: { ...item.props, savedCommand: { id: command.id, name: command.name.trim() } },
  };
  registerPendingRun(terminal.props.sessionId, plan.run);
  // The split goes into the active tab, whose workspace is the active one (the plan's).
  const current = activeTab();
  if (plan.target === 'split' && current) {
    splitWith(current.tab.id, current.tab.activePaneId, 'right', terminal);
  } else {
    const paneId = newId();
    const tab: Tab = { id: newId(), layout: createLayout(paneId, terminal), activePaneId: paneId };
    if (plan.workspaceId !== null) addTab(plan.workspaceId, tab);
    else addLooseTerminal(plan.cwd, t('workspaces.terminals.title'), tab);
  }
  // The session may only start once main has the layout that holds it.
  flushState();
  window.requestAnimationFrame(focusActivePane);
}

/** The new-tab button's menu: the saved commands offered here, then Save / Manage. */
export async function showSavedCommandsMenu(): Promise<void> {
  const workspace = activeWorkspace();
  const offered = useSettings
    .getState()
    .values.savedCommands.filter((command) => inScope(command, workspace));
  const { popupMenu } = await import('../../workbench/popupMenu');
  await popupMenu([
    ...(offered.length > 0
      ? offered.map((command) => ({
          id: `saved-${command.id}`,
          label: command.name.trim(),
          run: () => {
            void runSavedCommand(command);
          },
        }))
      : [{ id: 'saved-none', label: t('savedCommands.empty'), enabled: false, run: () => {} }]),
    'separator',
    'savedCommands.save',
    'savedCommands.manage',
  ]);
}

/**
 * Restart of a saved command's terminal: the command again (by id, in its configured folder)
 * while it exists; otherwise a plain shell, and the terminal is no longer named after it.
 */
export function restartLaunch(item: PaneItemOf<'terminal'>): SessionLaunch | null {
  const location = locateItem(item.id);
  const current = location?.item.type === 'terminal' ? location.item : item;
  const label = current.props.savedCommand;
  if (!label) return null;
  const command = useSettings
    .getState()
    .values.savedCommands.find((candidate) => candidate.id === label.id);
  const name = command?.name.trim();
  if (name !== label.name) {
    replaceItemProps(current.id, (previous) => {
      if (previous.type !== 'terminal') return previous;
      const { savedCommand: _old, ...props } = previous.props;
      return {
        ...previous,
        props: name !== undefined ? { ...props, savedCommand: { id: label.id, name } } : props,
      };
    });
  }
  if (!command) return null;
  const plan = launchPlan(command, {
    workspace: location?.workspace ?? null,
    activeTerminal: false,
    hasTab: false,
    home: userHome(),
  });
  return plan.kind === 'open' ? { run: plan.run, cwd: plan.cwd } : null;
}
