import type { MenuItemConstructorOptions } from 'electron';
import { commandDescriptors, type CommandDescriptor, type MenuSection } from '@shared/commands';
import { menuBinding, toAccelerator, type Keybinding } from '@shared/commands/keybinding';
import type { Translate } from '@shared/i18n';
import type { Settings } from '@shared/settings';

export interface MenuContext {
  readonly t: Translate;
  readonly keybindings: ReadonlyMap<string, readonly Keybinding[]>;
  readonly isPackaged: boolean;
  readonly settings: Settings;
  readonly runCommand: (commandId: string) => void;
  readonly setSetting: (key: 'appearance.colorScheme' | 'language', value: string) => void;
  readonly commands?: readonly CommandDescriptor[];
  /** Commands left out of the menu for now ("Check for Updates…" vs "Restart to Update"). */
  readonly hiddenCommands?: ReadonlySet<string>;
}

const separator: MenuItemConstructorOptions = { type: 'separator' };
const QUIT_GROUP = 9;

/** Shortcuts that only apply where the keyboard focus is: shown, but handled by the renderer. */
const FOCUS_CONTEXTS = new Set(['explorerFocus', 'terminalFocus', 'terminalExited', 'findFocus']);

function commandItem(command: CommandDescriptor, ctx: MenuContext): MenuItemConstructorOptions {
  const binding = menuBinding(ctx.keybindings.get(command.id));
  const focusScoped = (command.when ?? []).some((condition) => FOCUS_CONTEXTS.has(condition));
  const checkedBy = command.menu?.checkedBy;
  return {
    id: command.id,
    label: ctx.t(command.titleKey, command.titleParams),
    ...(checkedBy ? { type: 'checkbox' as const, checked: ctx.settings[checkedBy] } : {}),
    ...(binding
      ? {
          accelerator: toAccelerator(binding),
          // A registered ⏎ / ⌘↓ / ⌫ would be taken from every text field in the window.
          ...(focusScoped ? { registerAccelerator: false } : {}),
        }
      : {}),
    click: () => {
      ctx.runCommand(command.id);
    },
  };
}

/** Commands of one menu section, grouped (ascending group number) with separators between groups. */
function sectionItems(
  section: MenuSection,
  ctx: MenuContext,
  groupFilter: (group: number) => boolean = () => true,
): MenuItemConstructorOptions[] {
  const commands = (ctx.commands ?? commandDescriptors).filter(
    (command) =>
      command.menu?.section === section &&
      groupFilter(command.menu.group) &&
      (!command.devOnly || !ctx.isPackaged) &&
      !ctx.hiddenCommands?.has(command.id),
  );
  const groups = [...new Set(commands.map((command) => command.menu?.group ?? 0))].sort(
    (a, b) => a - b,
  );
  const items: MenuItemConstructorOptions[] = [];
  for (const group of groups) {
    if (items.length > 0) items.push(separator);
    for (const command of commands) {
      if (command.menu?.group === group) items.push(commandItem(command, ctx));
    }
  }
  return items;
}

function withSeparator(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.length > 0 ? [...items, separator] : [];
}

/** Builds the native menu from the central command list (labels localised, accelerators from keybindings). */
export function buildMenuTemplate(ctx: MenuContext): MenuItemConstructorOptions[] {
  const { t, settings } = ctx;
  // App-menu groups >= QUIT_GROUP go to the bottom, below the standard macOS items.
  const beforeQuit = sectionItems('app', ctx, (group) => group < QUIT_GROUP);
  const quitItems = sectionItems('app', ctx, (group) => group >= QUIT_GROUP);

  const radio = (
    label: string,
    key: 'appearance.colorScheme' | 'language',
    value: string,
  ): MenuItemConstructorOptions => ({
    label,
    type: 'radio',
    checked: settings[key] === value,
    click: () => {
      ctx.setSetting(key, value);
    },
  });

  return [
    {
      label: t('common.appName'),
      submenu: [
        { role: 'about', label: t('menu.app.about') },
        separator,
        ...withSeparator(beforeQuit),
        { role: 'services', label: t('menu.app.services') },
        separator,
        { role: 'hide', label: t('menu.app.hide') },
        { role: 'hideOthers', label: t('menu.app.hideOthers') },
        { role: 'unhide', label: t('menu.app.showAll') },
        separator,
        ...quitItems,
      ],
    },
    { label: t('menu.file'), submenu: sectionItems('file', ctx) },
    {
      label: t('menu.edit.title'),
      submenu: [
        { role: 'undo', label: t('menu.edit.undo') },
        { role: 'redo', label: t('menu.edit.redo') },
        separator,
        { role: 'cut', label: t('menu.edit.cut') },
        { role: 'copy', label: t('menu.edit.copy') },
        { role: 'paste', label: t('menu.edit.paste') },
        { role: 'selectAll', label: t('menu.edit.selectAll') },
        separator,
        ...sectionItems('edit', ctx),
      ],
    },
    {
      label: t('menu.view.title'),
      submenu: [
        ...withSeparator(sectionItems('view', ctx)),
        { label: t('menu.view.explorer'), submenu: sectionItems('explorer', ctx) },
        {
          label: t('menu.view.appearance'),
          submenu: [
            radio(t('menu.view.appearanceSystem'), 'appearance.colorScheme', 'system'),
            radio(t('menu.view.appearanceLight'), 'appearance.colorScheme', 'light'),
            radio(t('menu.view.appearanceDark'), 'appearance.colorScheme', 'dark'),
          ],
        },
        {
          label: t('menu.view.language'),
          submenu: [
            radio(t('menu.view.languageSystem'), 'language', 'system'),
            // Language names are shown in their own language on purpose.
            radio('English', 'language', 'en'),
            radio('Čeština', 'language', 'cs'),
          ],
        },
        separator,
        { role: 'togglefullscreen', label: t('menu.view.fullScreen') },
      ],
    },
    { label: t('menu.editor'), submenu: sectionItems('editor', ctx) },
    { label: t('menu.pane'), submenu: sectionItems('pane', ctx) },
    { label: t('menu.terminal'), submenu: sectionItems('terminal', ctx) },
    {
      label: t('menu.window.title'),
      role: 'window',
      submenu: [
        { role: 'minimize', label: t('menu.window.minimize') },
        { role: 'zoom', label: t('menu.window.zoom') },
        separator,
        ...withSeparator(sectionItems('window', ctx)),
        { label: t('menu.window.selectTab'), submenu: sectionItems('goTab', ctx) },
        { label: t('menu.window.selectWorkspace'), submenu: sectionItems('goWorkspace', ctx) },
        separator,
        { role: 'front', label: t('menu.window.front') },
      ],
    },
    { label: t('menu.help'), role: 'help', submenu: sectionItems('help', ctx) },
  ];
}
