import { defineCommands } from '../types';

const focused = ['explorerFocus', '!textInputFocus'] as const;

/**
 * File explorer commands. Listed before the terminal commands so that, while the explorer has
 * focus, shared keys (⌘↓, ⌘↑) act on the explorer. Plain-key and clipboard shortcuts carry no
 * menu entry (the Edit menu keeps its standard roles).
 */
export const explorerCommands = defineCommands([
  {
    id: 'explorer.focus',
    titleKey: 'explorer.commands.focus',
    keybindings: ['Shift+Cmd+E'],
    when: ['hasWorkspace'],
    menu: { section: 'view', group: 1.5 },
  },
  {
    id: 'explorer.newFile',
    titleKey: 'explorer.commands.newFile',
    keybindings: ['Alt+Cmd+N'],
    when: ['hasWorkspace'],
    menu: { section: 'file', group: 5 },
  },
  {
    id: 'explorer.newFolder',
    titleKey: 'explorer.commands.newFolder',
    keybindings: ['Shift+Cmd+N'],
    when: ['hasWorkspace'],
    menu: { section: 'file', group: 5 },
  },
  {
    id: 'explorer.open',
    titleKey: 'explorer.commands.open',
    keybindings: ['Cmd+Down'],
    when: focused,
    menu: { section: 'explorer', group: 1 },
  },
  {
    id: 'explorer.openToSide',
    titleKey: 'explorer.commands.openToSide',
    keybindings: ['Cmd+Enter'],
    when: focused,
    menu: { section: 'explorer', group: 1 },
  },
  {
    id: 'explorer.selectParent',
    titleKey: 'explorer.commands.selectParent',
    keybindings: ['Cmd+Up'],
    when: focused,
    menu: { section: 'explorer', group: 4 },
  },
  {
    id: 'explorer.rename',
    titleKey: 'explorer.commands.rename',
    keybindings: ['Enter', 'F2'],
    when: focused,
    menu: { section: 'explorer', group: 2 },
  },
  {
    id: 'explorer.duplicate',
    titleKey: 'explorer.commands.duplicate',
    keybindings: [],
    when: focused,
    menu: { section: 'explorer', group: 2 },
  },
  {
    id: 'explorer.delete',
    titleKey: 'explorer.commands.delete',
    keybindings: ['Cmd+Backspace'],
    when: focused,
    menu: { section: 'explorer', group: 2 },
    destructive: true,
  },
  { id: 'explorer.cut', titleKey: 'explorer.commands.cut', keybindings: ['Cmd+X'], when: focused },
  {
    id: 'explorer.copy',
    titleKey: 'explorer.commands.copy',
    keybindings: ['Cmd+C'],
    when: focused,
  },
  {
    id: 'explorer.paste',
    titleKey: 'explorer.commands.paste',
    keybindings: ['Cmd+V'],
    when: focused,
  },
  {
    id: 'explorer.selectAll',
    titleKey: 'explorer.commands.selectAll',
    keybindings: ['Cmd+A'],
    when: focused,
  },
  {
    id: 'explorer.copyPath',
    titleKey: 'explorer.commands.copyPath',
    keybindings: ['Alt+Cmd+C'],
    when: focused,
    menu: { section: 'explorer', group: 3 },
  },
  {
    id: 'explorer.copyRelativePath',
    titleKey: 'explorer.commands.copyRelativePath',
    keybindings: ['Shift+Alt+Cmd+C'],
    when: focused,
    menu: { section: 'explorer', group: 3 },
  },
  {
    id: 'explorer.undo',
    titleKey: 'explorer.commands.undo',
    keybindings: ['Cmd+Z'],
    when: focused,
  },
  {
    id: 'explorer.revealInFinder',
    titleKey: 'explorer.commands.revealInFinder',
    keybindings: ['Alt+Cmd+R'],
    when: focused,
    menu: { section: 'explorer', group: 1 },
  },
  {
    id: 'explorer.openDefault',
    titleKey: 'explorer.commands.openDefault',
    keybindings: [],
    when: focused,
    menu: { section: 'explorer', group: 1 },
  },
  {
    id: 'explorer.openTerminalHere',
    titleKey: 'explorer.commands.openTerminalHere',
    keybindings: [],
    when: focused,
    menu: { section: 'explorer', group: 1 },
  },
  {
    id: 'explorer.filter',
    titleKey: 'explorer.commands.filter',
    keybindings: ['Alt+Cmd+F'],
    // In an editor ⌥⌘F is Replace; with the explorer focused ⌘F (Edit › Find) filters.
    when: ['hasWorkspace', '!activeEditor'],
    menu: { section: 'explorer', group: 4 },
  },
  {
    id: 'explorer.collapseAll',
    titleKey: 'explorer.commands.collapseAll',
    keybindings: [],
    when: ['hasWorkspace'],
    menu: { section: 'explorer', group: 4 },
  },
  {
    id: 'explorer.refresh',
    titleKey: 'explorer.commands.refresh',
    keybindings: [],
    when: ['hasWorkspace'],
    menu: { section: 'explorer', group: 4 },
  },
  {
    id: 'explorer.toggleHidden',
    titleKey: 'explorer.commands.toggleHidden',
    keybindings: ['Shift+Cmd+.'],
    when: ['hasWorkspace'],
    menu: { section: 'explorer', group: 5, checkedBy: 'explorer.showHidden' },
  },
  {
    id: 'explorer.revealCwd',
    titleKey: 'explorer.commands.revealCwd',
    keybindings: [],
    when: ['hasWorkspace'],
    menu: { section: 'explorer', group: 4 },
  },
]);
