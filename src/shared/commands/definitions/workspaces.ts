import { defineCommands, type CommandDescriptor } from '../types';

/** ⌃1–⌃9 select workspaces (SPEC §14), like ⌘1–⌘9 select tabs. */
const gotoWorkspace: CommandDescriptor[] = Array.from({ length: 9 }, (_, index) => ({
  id: `workspace.goto${index + 1}`,
  titleKey: 'commands.workspace.goto',
  titleParams: { n: index + 1 },
  keybindings: [`Ctrl+${index + 1}`],
  when: ['hasWorkspace'],
  menu: { section: 'goWorkspace', group: 1 },
}));

export const workspaceCommands = defineCommands([
  {
    id: 'workspace.openFolder',
    titleKey: 'commands.workspace.openFolder',
    keybindings: ['Cmd+O'],
    menu: { section: 'file', group: 1 },
  },
  {
    id: 'workspace.rename',
    titleKey: 'commands.workspace.rename',
    keybindings: [],
    when: ['hasWorkspace'],
    menu: { section: 'file', group: 3 },
  },
  {
    id: 'workspace.revealInFinder',
    titleKey: 'commands.workspace.revealInFinder',
    keybindings: [],
    when: ['hasFolder'],
    menu: { section: 'file', group: 3 },
  },
  {
    id: 'workspace.close',
    titleKey: 'commands.workspace.close',
    keybindings: [],
    when: ['hasWorkspace'],
    menu: { section: 'file', group: 3 },
    destructive: true,
  },
  {
    id: 'workspace.next',
    titleKey: 'commands.workspace.next',
    keybindings: ['Ctrl+Cmd+]'],
    when: ['hasWorkspace'],
    menu: { section: 'window', group: 2 },
  },
  {
    id: 'workspace.previous',
    titleKey: 'commands.workspace.previous',
    keybindings: ['Ctrl+Cmd+['],
    when: ['hasWorkspace'],
    menu: { section: 'window', group: 2 },
  },
  ...gotoWorkspace,
]);
