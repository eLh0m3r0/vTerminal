/**
 * Saved commands (SPEC §4.2): shell commands the user keeps in settings.json (`savedCommands`)
 * and starts with one action — from the command palette, the new-tab button's menu or their own
 * shortcut. Pure: the schema, command ids and scope; the renderer carries a launch out
 * (features/savedCommands) and main starts the shell (`OpenSessionArgs.run`). What only an edit
 * or a launch needs is in ./plan (outside the initial renderer chunk).
 *
 * A saved command is never run by anything but an explicit launch: nothing here runs on load,
 * on restore after a reboot or when settings.json changes.
 */
import type { CommandDescriptor } from '../commands/types';
import * as v from '../schema';
import type { Workspace } from '../state/schema';

export const SAVED_COMMAND_TARGETS = ['tab', 'split', 'active'] as const;
export type SavedCommandTarget = (typeof SAVED_COMMAND_TARGETS)[number];
export const SAVED_COMMAND_FOLDERS = ['home', 'workspace', 'path'] as const;
export type SavedCommandFolder = (typeof SAVED_COMMAND_FOLDERS)[number];

/** Longest command text: it travels as one argument (octal-encoded over ssh, ≤ 32 KiB). */
export const MAX_COMMAND_LENGTH = 4000;
export const MAX_NAME_LENGTH = 200;
export const MAX_SAVED_COMMANDS = 200;

const notBlank = (what: string) => (text: string) =>
  text.trim() === '' ? `${what} must not be empty` : null;

/** The workspace a command belongs to, by its folder (and host): survives re-adding it. */
export const savedCommandScope = v.object({
  root: v.absolutePath(),
  /** SSH destination of an SSH workspace; absent for a folder of this Mac. */
  host: v.optional(v.string({ min: 1, max: 500 })),
});
export type SavedCommandScope = v.Infer<typeof savedCommandScope>;

export const savedCommandSchema = v.object({
  id: v.id(),
  name: v.refine(v.string({ min: 1, max: MAX_NAME_LENGTH }), notBlank('name')),
  /** Shell text, run exactly as written (never parsed or quoted by the app). */
  command: v.refine(v.string({ min: 1, max: MAX_COMMAND_LENGTH }), (text) =>
    text.includes('\0') ? 'must not contain NUL' : notBlank('command')(text),
  ),
  /** Where it runs; absent = a new tab. */
  target: v.optional(v.oneOf(SAVED_COMMAND_TARGETS)),
  /** Where a new terminal starts; absent = the home folder. */
  folder: v.optional(v.oneOf(SAVED_COMMAND_FOLDERS)),
  /** The folder for `folder: "path"` (absolute or `~/…`). */
  path: v.optional(v.string({ max: 4096 })),
  /** Only offered in this workspace; absent = in every workspace. */
  scope: v.optional(savedCommandScope),
});
export type SavedCommand = v.Infer<typeof savedCommandSchema>;

export const savedCommandList = v.refine(
  v.array(savedCommandSchema, { max: MAX_SAVED_COMMANDS }),
  (list) => {
    const ids = new Set<string>();
    for (const command of list) {
      if (ids.has(command.id)) return `duplicate id "${command.id}"`;
      ids.add(command.id);
    }
    return null;
  },
);

/** A workspace's folder (as `fileRootOf`, kept here so settings do not load the state schema). */
export function rootOf(workspace: Workspace): string | null {
  return (workspace.kind === 'local' || workspace.kind === 'ssh') && workspace.root !== undefined
    ? workspace.root
    : null;
}

// ------------------------------------------------------------------------------------------
// Commands, scope
// ------------------------------------------------------------------------------------------
/** Command ids of saved commands: `savedCommands.run.<id>` (keybindings use these). */
export const SAVED_COMMAND_PREFIX = 'savedCommands.run.';

export function savedCommandCommandId(id: string): string {
  return `${SAVED_COMMAND_PREFIX}${id}`;
}

/** The saved command id inside a command id, or null for any other command. */
export function savedCommandIdOf(commandId: string): string | null {
  return commandId.startsWith(SAVED_COMMAND_PREFIX)
    ? commandId.slice(SAVED_COMMAND_PREFIX.length) || null
    : null;
}

/** The command a saved command is in the palette, menus and the keybindings editor. */
export function savedCommandDescriptor(command: SavedCommand): CommandDescriptor {
  return {
    id: savedCommandCommandId(command.id),
    titleKey: 'commands.savedCommands.run',
    titleParams: { name: command.name.trim() },
    keybindings: [],
  };
}

/** The scope that names a workspace, or null for one that has no folder (terminal-only). */
export function scopeOf(workspace: Workspace): SavedCommandScope | null {
  const root = rootOf(workspace);
  if (root === null) return null;
  return workspace.kind === 'ssh' && workspace.sshHost !== undefined
    ? { root, host: workspace.sshHost }
    : { root };
}

export function sameScope(a: SavedCommandScope, b: SavedCommandScope): boolean {
  return a.root === b.root && (a.host ?? null) === (b.host ?? null);
}

/** Whether the command is offered while `workspace` is active. */
export function inScope(command: SavedCommand, workspace: Workspace | null): boolean {
  if (command.scope === undefined) return true;
  const scope = workspace ? scopeOf(workspace) : null;
  return scope !== null && sameScope(command.scope, scope);
}

/** What main runs in a new terminal (OpenSessionArgs.run). */
export interface SessionRun {
  readonly command: string;
  /**
   * SSH terminals only: the remote folder as the user wrote it (`~`, `~/…` or absolute), so the
   * remote shell resolves it; a missing one ends the run with a message instead of running the
   * command elsewhere.
   */
  readonly folder?: string;
}
