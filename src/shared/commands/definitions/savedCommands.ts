import { defineCommands } from '../types';

/**
 * Saved commands (SPEC §4.2). Each saved command is a command of its own as well
 * (`savedCommands.run.<id>`, built from settings in the renderer — see
 * `@shared/savedCommands/model`), so it has a palette entry and can take a shortcut.
 */
export const savedCommandCommands = defineCommands([
  {
    id: 'savedCommands.save',
    titleKey: 'commands.savedCommands.save',
    keybindings: [],
    menu: { section: 'terminal', group: 6 },
  },
  {
    id: 'savedCommands.manage',
    titleKey: 'commands.savedCommands.manage',
    keybindings: [],
    menu: { section: 'terminal', group: 6 },
  },
]);
