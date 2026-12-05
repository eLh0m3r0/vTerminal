/**
 * The central command list. Every user action that has a shortcut, a menu entry or (later) a
 * palette entry is a command here. Feature groups live in ./definitions (one line each below);
 * run handlers are registered by the renderer (or main, for `scope: 'main'`).
 */
import { agentCommands } from './definitions/agents';
import { appCommands } from './definitions/app';
import { editCommands } from './definitions/edit';
import { editorCommands } from './definitions/editor';
import { explorerCommands } from './definitions/explorer';
import { helpCommands } from './definitions/help';
import { paletteCommands } from './definitions/palette';
import { paneCommands } from './definitions/panes';
import { savedCommandCommands } from './definitions/savedCommands';
import { sshCommands } from './definitions/ssh';
import { tabCommands } from './definitions/tabs';
import { terminalCommands } from './definitions/terminal';
import { viewCommands } from './definitions/view';
import { workspaceCommands } from './definitions/workspaces';
import { parseKeybinding, type Keybinding } from './keybinding';
import type { CommandDescriptor } from './types';

export * from './types';

export const commandDescriptors: readonly CommandDescriptor[] = [
  ...appCommands,
  ...workspaceCommands,
  ...tabCommands,
  ...paneCommands,
  ...explorerCommands,
  ...terminalCommands,
  ...savedCommandCommands,
  ...editorCommands,
  ...viewCommands,
  ...sshCommands,
  ...paletteCommands,
  ...agentCommands,
  ...helpCommands,
  ...editCommands,
];

const byId = new Map(commandDescriptors.map((command) => [command.id, command]));

export function getCommand(id: string): CommandDescriptor | undefined {
  return byId.get(id);
}

export type KeybindingOverrides = Readonly<Record<string, string | readonly string[] | null>>;

/**
 * Effective keybindings per command after applying user overrides from settings.json
 * (`null` unbinds, a string or list replaces the defaults). Invalid strings are skipped.
 */
export function effectiveKeybindings(
  overrides: KeybindingOverrides,
  commands: readonly CommandDescriptor[] = commandDescriptors,
): Map<string, Keybinding[]> {
  const result = new Map<string, Keybinding[]>();
  for (const command of commands) {
    const override = Object.hasOwn(overrides, command.id) ? overrides[command.id] : undefined;
    const texts =
      override === undefined
        ? command.keybindings
        : override === null
          ? []
          : typeof override === 'string'
            ? [override]
            : override;
    const parsed: Keybinding[] = [];
    for (const text of texts) {
      const binding = parseKeybinding(text);
      if (binding) parsed.push(binding);
    }
    result.set(command.id, parsed);
  }
  return result;
}
