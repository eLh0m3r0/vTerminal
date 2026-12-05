/**
 * Saved commands in the workbench (SPEC §4.2), the part loaded with the app: the commands
 * "Save Command…" / "Manage Saved Commands…", the dynamic `savedCommands.run.<id>` commands
 * (palette, shortcuts) and the new-tab button's menu. Everything else is ./run, loaded on the
 * first use (it is kept out of the initial chunk). Running is always the user's explicit action.
 */
import { create } from 'zustand';
import type { CommandDescriptor } from '@shared/commands';
import {
  inScope,
  savedCommandDescriptor,
  savedCommandIdOf,
  type SavedCommand,
} from '@shared/savedCommands/model';
import { registerCommandHandlers, registerDynamicCommands } from '../../commands/registry';
import { useSettings } from '../../store/settings';
import { activeWorkspace } from '../../store/workspace';
import { openSettings } from '../../workbench/open';

/**
 * Save Command…: Settings › Saved Commands opens its editor for a new command with this text
 * (the panel takes the request and clears it).
 */
export const useSavedCommandsUi = create<{
  readonly pending: { readonly command: string } | null;
}>(() => ({ pending: null }));

const list = (): readonly SavedCommand[] => useSettings.getState().values.savedCommands;
const find = (commandId: string): SavedCommand | undefined => {
  const id = savedCommandIdOf(commandId);
  return list().find((command) => command.id === id);
};
const load = () => import('./run');

/** The new-tab button's menu: the saved commands offered here, then Save / Manage. */
export function showSavedCommandsMenu(): void {
  void load().then((run) => run.showSavedCommandsMenu());
}

let cachedFor: readonly SavedCommand[] | null = null;
let cached: readonly CommandDescriptor[] = [];

export function installSavedCommands(): void {
  registerCommandHandlers({
    'savedCommands.save': () => load().then((run) => run.saveNewCommand()),
    'savedCommands.manage': () => {
      openSettings('savedCommands');
    },
  });
  registerDynamicCommands({
    all: () => {
      if (cachedFor !== list()) {
        cachedFor = list();
        cached = cachedFor.map(savedCommandDescriptor);
      }
      return cached;
    },
    available: (commandId) => {
      const command = find(commandId);
      return command !== undefined && inScope(command, activeWorkspace());
    },
    run: async (commandId) => {
      const command = find(commandId);
      if (command) await (await load()).runSavedCommand(command);
    },
    subscribe: (listener) =>
      useSettings.subscribe((state, previous) => {
        if (state.values.savedCommands !== previous.values.savedCommands) listener();
      }),
  });
}
