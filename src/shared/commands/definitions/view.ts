import { defineCommands } from '../types';

export const viewCommands = defineCommands([
  {
    id: 'view.toggleLeftSidebar',
    titleKey: 'commands.view.toggleLeftSidebar',
    keybindings: ['Cmd+B'],
    menu: { section: 'view', group: 1 },
  },
  {
    id: 'view.toggleRightSidebar',
    titleKey: 'commands.view.toggleRightSidebar',
    keybindings: ['Alt+Cmd+B'],
    menu: { section: 'view', group: 1 },
  },
  {
    id: 'view.toggleStatusBar',
    titleKey: 'commands.view.toggleStatusBar',
    keybindings: [],
    menu: { section: 'view', group: 1, checkedBy: 'statusBar.visible' },
  },
  {
    // Flips between the light and dark theme (whichever is showing now) and stops following macOS.
    id: 'view.toggleColorScheme',
    titleKey: 'commands.view.toggleColorScheme',
    keybindings: [],
    menu: { section: 'view', group: 1.8 },
  },
  {
    // ⌃1–⌃9 select workspaces; ⌃0 goes to their list (shells get no ⌃digit anyway).
    id: 'view.focusWorkspaces',
    titleKey: 'commands.view.focusWorkspaces',
    keybindings: ['Ctrl+0'],
    menu: { section: 'view', group: 1.5 },
  },
  {
    id: 'view.focusActivePane',
    titleKey: 'commands.view.focusActivePane',
    keybindings: ['Cmd+Escape'],
    when: ['hasTab'],
    menu: { section: 'view', group: 1.5 },
  },
  {
    id: 'view.uiZoomIn',
    titleKey: 'commands.view.uiZoomIn',
    keybindings: ['Ctrl+Cmd+=', 'Ctrl+Cmd+Plus'],
    menu: { section: 'view', group: 1.8 },
  },
  {
    id: 'view.uiZoomOut',
    titleKey: 'commands.view.uiZoomOut',
    keybindings: ['Ctrl+Cmd+-'],
    menu: { section: 'view', group: 1.8 },
  },
  {
    id: 'view.uiZoomReset',
    titleKey: 'commands.view.uiZoomReset',
    keybindings: ['Ctrl+Cmd+0'],
    menu: { section: 'view', group: 1.8 },
  },
  {
    id: 'view.zoomIn',
    titleKey: 'commands.view.zoomIn',
    keybindings: ['Cmd+=', 'Cmd+Plus'],
    menu: { section: 'view', group: 2 },
  },
  {
    id: 'view.zoomOut',
    titleKey: 'commands.view.zoomOut',
    keybindings: ['Cmd+-'],
    menu: { section: 'view', group: 2 },
  },
  {
    id: 'view.zoomReset',
    titleKey: 'commands.view.zoomReset',
    keybindings: ['Cmd+0'],
    menu: { section: 'view', group: 2 },
  },
  {
    // Also in the packaged app: the way out of a broken window. Terminals keep running.
    id: 'view.reloadWindow',
    titleKey: 'commands.view.reloadWindow',
    keybindings: [],
    menu: { section: 'view', group: 9 },
    scope: 'main',
  },
]);
