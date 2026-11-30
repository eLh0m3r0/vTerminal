import { defineCommands } from '../types';

/**
 * Edit › Find: one set of commands for whatever has the focus — the terminal's find bar, the
 * editor's search panel, the search item's query, the settings search or the explorer filter.
 */
export const editCommands = defineCommands([
  {
    id: 'edit.find',
    titleKey: 'commands.edit.find',
    keybindings: ['Cmd+F'],
    when: ['hasTab'],
    menu: { section: 'edit', group: 1 },
  },
  {
    id: 'edit.findNext',
    titleKey: 'commands.edit.findNext',
    keybindings: ['Cmd+G'],
    when: ['hasTab'],
    menu: { section: 'edit', group: 1 },
  },
  {
    id: 'edit.findPrevious',
    titleKey: 'commands.edit.findPrevious',
    keybindings: ['Shift+Cmd+G'],
    when: ['hasTab'],
    menu: { section: 'edit', group: 1 },
  },
  {
    id: 'edit.replace',
    titleKey: 'commands.edit.replace',
    keybindings: ['Alt+Cmd+F'],
    when: ['activeEditor', '!explorerFocus'],
    menu: { section: 'edit', group: 1 },
  },
]);
