import { defineCommands, type CommandDescriptor } from '../types';

const gotoTab: CommandDescriptor[] = Array.from({ length: 9 }, (_, index) => ({
  id: `tab.goto${index + 1}`,
  titleKey: 'commands.tab.goto',
  titleParams: { n: index + 1 },
  keybindings: [`Cmd+${index + 1}`],
  when: ['hasWorkspace'],
  menu: { section: 'goTab', group: 1 },
}));

export const tabCommands = defineCommands([
  {
    id: 'tab.new',
    titleKey: 'commands.tab.new',
    keybindings: ['Cmd+T'],
    when: ['hasWorkspace'],
    menu: { section: 'file', group: 2 },
  },
  {
    id: 'tab.duplicate',
    titleKey: 'commands.tab.duplicate',
    keybindings: [],
    when: ['hasTab'],
    menu: { section: 'file', group: 2 },
  },
  {
    id: 'tab.rename',
    titleKey: 'commands.tab.rename',
    keybindings: [],
    when: ['hasTab'],
    menu: { section: 'file', group: 2 },
  },
  {
    id: 'tab.close',
    titleKey: 'commands.tab.close',
    keybindings: ['Shift+Cmd+W'],
    when: ['hasTab'],
    menu: { section: 'file', group: 4 },
    destructive: true,
  },
  {
    id: 'tab.closeOthers',
    titleKey: 'commands.tab.closeOthers',
    keybindings: [],
    when: ['hasTab'],
    menu: { section: 'file', group: 4 },
    destructive: true,
  },
  {
    id: 'tab.next',
    titleKey: 'commands.tab.next',
    keybindings: ['Shift+Cmd+]'],
    when: ['hasTab'],
    menu: { section: 'window', group: 1 },
  },
  {
    id: 'tab.previous',
    titleKey: 'commands.tab.previous',
    keybindings: ['Shift+Cmd+['],
    when: ['hasTab'],
    menu: { section: 'window', group: 1 },
  },
  ...gotoTab,
]);
