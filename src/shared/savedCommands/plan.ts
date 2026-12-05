/**
 * Saved commands (SPEC §4.2), the parts only an edit or a launch needs (kept out of the initial
 * renderer chunk): validation of a draft, its stored form, and how a launch goes.
 */
import type { Workspace } from '../state/schema';
import { MAX_COMMAND_LENGTH, rootOf, type SavedCommand, type SessionRun } from './model';

// ------------------------------------------------------------------------------------------
// Editing
// ------------------------------------------------------------------------------------------
export interface SavedCommandProblems {
  readonly name?: 'required';
  readonly command?: 'required' | 'tooLong';
  readonly path?: 'required' | 'notAbsolute';
}

/** What keeps a draft from being saved (empty when it can be). */
export function savedCommandProblems(draft: SavedCommand): SavedCommandProblems {
  const problems: { -readonly [K in keyof SavedCommandProblems]: SavedCommandProblems[K] } = {};
  if (draft.name.trim() === '') problems.name = 'required';
  if (draft.command.trim() === '') problems.command = 'required';
  else if (draft.command.length > MAX_COMMAND_LENGTH) problems.command = 'tooLong';
  if (draft.folder === 'path') {
    const path = (draft.path ?? '').trim();
    if (path === '') problems.path = 'required';
    else if (!path.startsWith('/') && path !== '~' && !path.startsWith('~/'))
      problems.path = 'notAbsolute';
  }
  return problems;
}

/** The stored form of a valid draft: trimmed, without defaults or unused fields. */
export function normalizeSavedCommand(draft: SavedCommand): SavedCommand {
  const name = draft.name.trim();
  // The command keeps inner whitespace exactly; only a trailing line break is dropped (an
  // Enter typed at the end of the field would otherwise end up as an empty line).
  const command = draft.command.replace(/[\r\n]+$/, '');
  const path = (draft.path ?? '').trim();
  return {
    id: draft.id,
    name,
    command,
    ...(draft.target !== undefined && draft.target !== 'tab' ? { target: draft.target } : {}),
    ...(draft.target !== 'active' && draft.folder !== undefined && draft.folder !== 'home'
      ? { folder: draft.folder }
      : {}),
    ...(draft.target !== 'active' && draft.folder === 'path' ? { path } : {}),
    ...(draft.scope !== undefined ? { scope: draft.scope } : {}),
  };
}

// ------------------------------------------------------------------------------------------
// Launching
// ------------------------------------------------------------------------------------------
export type LaunchPlan =
  /** Typed into the active terminal, followed by Enter. */
  | { readonly kind: 'type'; readonly text: string }
  | {
      readonly kind: 'open';
      readonly target: 'tab' | 'split';
      /** The workspace the terminal belongs to; null = a loose terminal (no workspace). */
      readonly workspaceId: string | null;
      /** Local start folder (for an SSH terminal: the workspace root, the remote side decides). */
      readonly cwd: string;
      /** A local folder the user named: it must exist (checked before the terminal opens). */
      readonly mustExist: boolean;
      readonly run: SessionRun;
    };

export interface LaunchContext {
  readonly workspace: Workspace | null;
  /** The active pane shows a running terminal (not one whose process ended). */
  readonly activeTerminal: boolean;
  /** Whether the active tab can take a split (there is one). */
  readonly hasTab: boolean;
  readonly home: string;
}

export function expandHome(path: string, home: string): string {
  if (path === '~') return home;
  return path.startsWith('~/') ? `${home}/${path.slice(2)}` : path;
}

/** Text typed into a terminal for the command: line breaks as Return, then Return. */
export function typedText(command: string): string {
  return `${command.replace(/\r\n|\n/g, '\r')}\r`;
}

/**
 * How a launch goes. A command meant for the active terminal starts in a new tab when there is
 * none (or its process ended); a split without a tab is a new tab too. New terminals belong to
 * the active workspace — in an SSH workspace that means on its host, exactly like ⌘T there —
 * or, with no workspace (or the built-in terminal group), to the loose terminals.
 */
export function launchPlan(command: SavedCommand, context: LaunchContext): LaunchPlan {
  const target = command.target ?? 'tab';
  if (target === 'active' && context.activeTerminal)
    return { kind: 'type', text: typedText(command.command) };
  const { workspace, home } = context;
  const usable = workspace !== null && workspace.kind !== 'sessions' ? workspace : null;
  const root = usable ? rootOf(usable) : null;
  const remote = usable?.kind === 'ssh';
  const folder = target === 'active' ? 'home' : (command.folder ?? 'home');
  const path = (command.path ?? '').trim();
  const openTarget: 'tab' | 'split' = target === 'split' && context.hasTab ? 'split' : 'tab';
  const base = {
    kind: 'open' as const,
    target: openTarget,
    workspaceId: usable?.id ?? null,
  };
  if (remote && root !== null) {
    const remoteFolder = folder === 'workspace' ? root : folder === 'path' && path ? path : '~';
    return {
      ...base,
      cwd: root,
      mustExist: false,
      run: { command: command.command, folder: remoteFolder },
    };
  }
  if (folder === 'workspace') {
    return { ...base, cwd: root ?? home, mustExist: false, run: { command: command.command } };
  }
  if (folder === 'path' && path !== '') {
    const expanded = expandHome(path, home);
    if (expanded.startsWith('/'))
      return { ...base, cwd: expanded, mustExist: true, run: { command: command.command } };
  }
  return { ...base, cwd: home, mustExist: false, run: { command: command.command } };
}
