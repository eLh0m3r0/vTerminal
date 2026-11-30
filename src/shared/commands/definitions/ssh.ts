import { defineCommands } from '../types';

export const sshCommands = defineCommands([
  {
    id: 'workspace.addSsh',
    titleKey: 'commands.workspace.addSsh',
    keybindings: ['Shift+Cmd+O'],
    menu: { section: 'file', group: 1 },
  },
]);
