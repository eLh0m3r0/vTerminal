import { defineCommands } from '../types';

export const appCommands = defineCommands([
  {
    id: 'app.openSettings',
    titleKey: 'commands.app.openSettings',
    keybindings: ['Cmd+,'],
    menu: { section: 'app', group: 1 },
  },
  {
    id: 'app.openSettingsFile',
    titleKey: 'commands.app.openSettingsFile',
    keybindings: [],
    menu: { section: 'app', group: 1 },
    scope: 'main',
  },
  {
    id: 'app.quitAndEndSessions',
    titleKey: 'commands.app.quitAndEndSessions',
    keybindings: ['Alt+Cmd+Q'],
    menu: { section: 'app', group: 9 },
    scope: 'main',
    destructive: true,
  },
  {
    id: 'app.quit',
    titleKey: 'commands.app.quit',
    keybindings: ['Cmd+Q'],
    menu: { section: 'app', group: 9 },
    scope: 'main',
    destructive: true,
  },
  {
    id: 'app.toggleDevTools',
    titleKey: 'commands.app.toggleDevTools',
    keybindings: ['Alt+Cmd+I'],
    menu: { section: 'view', group: 9 },
    scope: 'main',
    devOnly: true,
  },
]);
