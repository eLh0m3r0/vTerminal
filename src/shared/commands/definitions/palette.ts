import { defineCommands } from '../types';

export const paletteCommands = defineCommands([
  {
    id: 'palette.commands',
    titleKey: 'commands.palette.commands',
    keybindings: ['Shift+Cmd+P'],
    menu: { section: 'view', group: 0 },
  },
  {
    id: 'palette.theme',
    titleKey: 'commands.palette.theme',
    keybindings: [],
    menu: { section: 'view', group: 3 },
  },
  {
    id: 'palette.language',
    titleKey: 'commands.palette.language',
    keybindings: [],
  },
]);
