import { defineCommands } from '../types';

export const helpCommands = defineCommands([
  {
    id: 'help.keyboardShortcuts',
    titleKey: 'commands.help.keyboardShortcuts',
    keybindings: [],
    menu: { section: 'help', group: 1 },
  },
  {
    id: 'help.privacy',
    titleKey: 'commands.help.privacy',
    keybindings: [],
    menu: { section: 'help', group: 1 },
  },
  {
    id: 'help.showLogs',
    titleKey: 'commands.help.showLogs',
    keybindings: [],
    menu: { section: 'help', group: 2 },
    scope: 'main',
  },
]);
