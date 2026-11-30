import { defineCommands } from '../types';

export const agentCommands = defineCommands([
  {
    id: 'agents.nextWaiting',
    titleKey: 'commands.agents.nextWaiting',
    keybindings: ['Alt+Cmd+A'],
    menu: { section: 'window', group: 3 },
  },
  {
    id: 'agents.showAttention',
    titleKey: 'commands.agents.showAttention',
    keybindings: ['Shift+Alt+Cmd+A'],
    menu: { section: 'window', group: 3 },
  },
]);
