import type { MessageKey, MessageParams } from '../i18n';
import type { Settings } from '../settings';

/** Context flags evaluated by the renderer before running a command or matching a shortcut. */
export type ContextKey =
  | 'terminalFocus'
  | 'activeTerminal'
  /** The active item shows a file's text (editor, or a preview item of a text file). */
  | 'activeEditor'
  /** The active tab is a loose terminal (the built-in terminals group). */
  | 'looseTerminal'
  /** The active item is about a file (editor, preview or diff). */
  | 'activeFile'
  | 'terminalExited'
  | 'textInputFocus'
  | 'findFocus'
  | 'hasWorkspace'
  /** The active workspace is bound to a folder (not the terminal-only "Recovered sessions"). */
  | 'hasFolder'
  | 'hasTab'
  | 'multiplePanes'
  | 'paneZoomed'
  | 'explorerFocus';

/** All listed conditions must hold; a leading "!" negates one. */
export type When = readonly (ContextKey | `!${ContextKey}`)[];

export type MenuSection =
  | 'app'
  | 'file'
  | 'edit'
  | 'view'
  /** Editor actions (go to line, word wrap, preview, changes). */
  | 'editor'
  | 'pane'
  | 'terminal'
  | 'window'
  | 'help'
  /** Submenus: View › Explorer, Window › Select Tab, Window › Select Workspace. */
  | 'explorer'
  | 'goTab'
  | 'goWorkspace';

export interface MenuPlacement {
  readonly section: MenuSection;
  /** Items with different groups are separated by a separator; groups sort ascending. */
  readonly group: number;
  /** A checkbox item whose check mark mirrors this boolean setting (e.g. word wrap). */
  readonly checkedBy?: BooleanSettingKey;
}

export type BooleanSettingKey = {
  [K in keyof Settings]: Settings[K] extends boolean ? K : never;
}[keyof Settings];

export interface CommandDescriptor {
  readonly id: string;
  readonly titleKey: MessageKey;
  readonly titleParams?: MessageParams;
  /** Default keybindings (first one is shown in menus). */
  readonly keybindings: readonly string[];
  readonly when?: When;
  readonly menu?: MenuPlacement;
  /** `main`: handled in the main process (menu or forwarded from the renderer). */
  readonly scope?: 'main';
  /** Only offered in development builds. */
  readonly devOnly?: boolean;
  /** Ends sessions or discards work: never offered by the palette until the user types for it. */
  readonly destructive?: boolean;
}

export function defineCommands<const T extends readonly CommandDescriptor[]>(commands: T): T {
  return commands;
}
