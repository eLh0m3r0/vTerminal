/**
 * Renderer half of the command system: run handlers for the descriptors in @shared/commands,
 * `when`-context evaluation and the keyboard dispatcher. Menus (main), shortcuts (here) and later
 * the palette all end up in `runCommand`.
 */
import {
  commandDescriptors,
  effectiveKeybindings,
  getCommand,
  type CommandDescriptor,
  type ContextKey,
} from '@shared/commands';
import { eventKeybindingIds, keybindingId, type Keybinding } from '@shared/commands/keybinding';
import { findPane, listPanes } from '@shared/layout';
import { isFileWorkspace } from '@shared/state/schema';
import { bridge } from '../ipc';
import { useSessions } from '../store/sessions';
import { useSettings } from '../store/settings';
import { activeTab, activeWorkspace } from '../store/workspace';
import { runMainCommand } from '../workbench/actions';

export type CommandHandler = () => void | Promise<void>;

const handlers = new Map<string, CommandHandler>();

/**
 * Commands that come and go with the settings (saved commands, SPEC §4.2): not in the static
 * list, so neither in the native menu, but in the palette, the keybindings editor and the
 * keyboard dispatcher like any other.
 */
export interface DynamicCommands {
  /** Every one of them (the keybindings editor, the shortcut index). */
  all(): readonly CommandDescriptor[];
  /** Whether one is offered now (e.g. a saved command of another workspace is not). */
  available(id: string): boolean;
  run(id: string): void | Promise<void>;
  /** Calls `listener` whenever the list may have changed; returns an unsubscribe. */
  subscribe(listener: () => void): () => void;
}

let dynamic: DynamicCommands | null = null;

export function registerDynamicCommands(commands: DynamicCommands): void {
  dynamic = commands;
  dynamic.subscribe(rebuildIndex);
  rebuildIndex();
}

/** Static and dynamic commands (the keybindings editor lists them all). */
export function allCommands(): readonly CommandDescriptor[] {
  return dynamic ? [...commandDescriptors, ...dynamic.all()] : commandDescriptors;
}

/** Commands offered right now (palette): every static one, the dynamic ones in scope. */
export function offeredCommands(): readonly CommandDescriptor[] {
  const extra = dynamic;
  return extra
    ? [...commandDescriptors, ...extra.all().filter((command) => extra.available(command.id))]
    : commandDescriptors;
}

/** A static or dynamic command by id. */
export function lookupCommand(id: string): CommandDescriptor | undefined {
  return getCommand(id) ?? dynamic?.all().find((command) => command.id === id);
}

/** Each feature registers the handlers of its commands (one call per feature). */
export function registerCommandHandlers(map: Readonly<Record<string, CommandHandler>>): void {
  for (const [id, handler] of Object.entries(map)) {
    if (!getCommand(id)) throw new Error(`handler for unknown command ${id}`);
    handlers.set(id, handler);
  }
}

function activeElementIn(selector: string): boolean {
  const element = document.activeElement;
  return element instanceof Element && element.closest(selector) !== null;
}

export function currentContext(): Readonly<Record<ContextKey, boolean>> {
  const workspace = activeWorkspace();
  const location = activeTab();
  const pane = location ? findPane(location.tab.layout, location.tab.activePaneId) : null;
  const item = pane?.items.find((candidate) => candidate.id === pane.activeItemId);
  const terminalFocus = activeElementIn('[data-terminal]');
  const element = document.activeElement;
  const textInputFocus =
    !terminalFocus &&
    element instanceof HTMLElement &&
    (element.tagName === 'INPUT' || element.tagName === 'TEXTAREA' || element.isContentEditable);
  const activeTerminal = item?.type === 'terminal';
  const exited =
    item?.type === 'terminal' &&
    useSessions.getState().infos[item.props.sessionId]?.status === 'exited';
  return {
    terminalFocus,
    activeTerminal,
    activeEditor: item?.type === 'editor' || item?.type === 'preview',
    looseTerminal: workspace?.kind === 'terminals',
    activeFile: item !== undefined && 'path' in item.props,
    terminalExited: terminalFocus && exited,
    textInputFocus,
    findFocus: activeElementIn('.find-bar'),
    hasWorkspace: workspace !== null,
    hasFolder: workspace !== null && isFileWorkspace(workspace),
    hasTab: location !== null,
    multiplePanes:
      location !== null &&
      location.tab.zoomedPaneId === undefined &&
      listPanes(location.tab.layout).length > 1,
    paneZoomed: location?.tab.zoomedPaneId !== undefined,
    explorerFocus: activeElementIn('[data-explorer]'),
  };
}

export function isEnabled(command: CommandDescriptor, context = currentContext()): boolean {
  if (dynamic && !getCommand(command.id) && !dynamic.available(command.id)) return false;
  for (const condition of command.when ?? []) {
    const negated = condition.startsWith('!');
    const key = (negated ? condition.slice(1) : condition) as ContextKey;
    if (context[key] === negated) return false;
  }
  return true;
}

/** Runs a command if its `when` holds. Returns whether it ran. */
export function runCommand(id: string): boolean {
  const command = lookupCommand(id);
  if (!command || !isEnabled(command)) return false;
  if (command.scope === 'main') {
    runMainCommand(id);
    return true;
  }
  const own = dynamic;
  const handler =
    handlers.get(id) ?? (own && !getCommand(id) ? (): void | Promise<void> => own.run(id) : null);
  if (!handler) return false;
  void Promise.resolve(handler()).catch((error: unknown) => {
    bridge.app.log(
      'error',
      `command ${id} failed: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`,
    );
  });
  return true;
}

// ------------------------------------------------------------------------------------------
// Keyboard
// ------------------------------------------------------------------------------------------
let bindingIndex = new Map<string, CommandDescriptor[]>();

function rebuildIndex(): void {
  const commands = allCommands();
  const effective = effectiveKeybindings(useSettings.getState().values.keybindings, commands);
  const next = new Map<string, CommandDescriptor[]>();
  for (const command of commands) {
    if (command.devOnly && import.meta.env.PROD) continue;
    for (const binding of effective.get(command.id) ?? []) {
      const id = keybindingId(binding);
      next.set(id, [...(next.get(id) ?? []), command]);
    }
  }
  bindingIndex = next;
}

/** Effective first binding of a command (for tooltips). */
export function keybindingFor(commandId: string): Keybinding | undefined {
  const command = lookupCommand(commandId);
  if (!command) return undefined;
  return effectiveKeybindings(useSettings.getState().values.keybindings, [command]).get(
    commandId,
  )?.[0];
}

/**
 * A modal surface (dialog, quick open) is open: app shortcuts and menu commands must not act on
 * the window behind it. Its own keys (and the Edit menu's text roles) keep working.
 */
export function modalOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}

function onKeyDown(event: KeyboardEvent): void {
  // Auto-repeat only for chorded shortcuts (e.g. holding ⌃⌘→ keeps resizing), never for plain keys.
  if (event.isComposing || (event.repeat && !event.metaKey && !event.ctrlKey)) return;
  // Not prevented either: the native Edit menu (copy/paste in the dialog's fields) still works,
  // and our own menu accelerators arriving as `command` events are dropped below.
  if (modalOpen()) return;
  // Elements that record shortcuts themselves (the keybinding editor) receive every key.
  if (event.target instanceof Element && event.target.closest('[data-keyboard-capture]')) return;
  const context = currentContext();
  for (const id of eventKeybindingIds(event)) {
    const command = bindingIndex.get(id)?.find((candidate) => isEnabled(candidate, context));
    if (!command) continue;
    event.preventDefault();
    event.stopPropagation();
    runCommand(command.id);
    return;
  }
}

export function installKeyboard(): void {
  rebuildIndex();
  useSettings.subscribe((state, previous) => {
    if (state.values.keybindings !== previous.values.keybindings) rebuildIndex();
  });
  // Capture phase: runs before xterm.js sees the key, so bound shortcuts never reach the shell.
  window.addEventListener('keydown', onKeyDown, { capture: true });
  bridge.app.on('command', (commandId) => {
    if (modalOpen()) return;
    runCommand(commandId);
  });
}
