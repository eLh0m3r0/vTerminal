import { defineCommands } from '../types';

export const terminalCommands = defineCommands([
  {
    // A loose terminal (no workspace), in the folder set in Settings › Terminal.
    id: 'terminal.newLoose',
    titleKey: 'commands.terminal.newLoose',
    keybindings: ['Shift+Cmd+T'],
    menu: { section: 'file', group: 2 },
  },
  {
    id: 'terminal.openFolderAsWorkspace',
    titleKey: 'commands.terminal.openFolderAsWorkspace',
    keybindings: [],
    when: ['looseTerminal'],
    menu: { section: 'terminal', group: 5 },
  },
  {
    id: 'terminal.copy',
    titleKey: 'commands.terminal.copy',
    keybindings: ['Cmd+C'],
    when: ['terminalFocus'],
  },
  {
    id: 'terminal.paste',
    titleKey: 'commands.terminal.paste',
    keybindings: ['Cmd+V'],
    when: ['terminalFocus'],
  },
  {
    id: 'terminal.selectAll',
    titleKey: 'commands.terminal.selectAll',
    keybindings: ['Cmd+A'],
    when: ['terminalFocus'],
  },
  {
    id: 'terminal.clear',
    titleKey: 'commands.terminal.clear',
    keybindings: ['Cmd+K'],
    when: ['activeTerminal', '!textInputFocus'],
    menu: { section: 'terminal', group: 2 },
  },
  {
    id: 'terminal.openSelection',
    titleKey: 'commands.terminal.openSelection',
    keybindings: [],
    when: ['activeTerminal'],
    menu: { section: 'terminal', group: 2 },
  },
  {
    id: 'terminal.previousPrompt',
    titleKey: 'commands.terminal.previousPrompt',
    keybindings: ['Cmd+Up'],
    // ⌘↑/⌘↓ move the selection in a focused explorer instead.
    when: ['activeTerminal', '!textInputFocus', '!explorerFocus'],
    menu: { section: 'terminal', group: 3 },
  },
  {
    id: 'terminal.nextPrompt',
    titleKey: 'commands.terminal.nextPrompt',
    keybindings: ['Cmd+Down'],
    // ⌘↑/⌘↓ move the selection in a focused explorer instead.
    when: ['activeTerminal', '!textInputFocus', '!explorerFocus'],
    menu: { section: 'terminal', group: 3 },
  },
  {
    id: 'terminal.restart',
    titleKey: 'commands.terminal.restart',
    keybindings: ['Enter'],
    when: ['terminalExited'],
    menu: { section: 'terminal', group: 4 },
  },
]);
