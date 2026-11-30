/**
 * Keybinding editing (Settings › Keyboard Shortcuts): recording a shortcut from a key event,
 * writing it in settings.json syntax, conflict detection that respects `when` contexts, and
 * computing the minimal override record.
 */
import type { KeybindingOverrides } from './index';
import {
  eventCodeKey,
  keybindingId,
  parseKeybinding,
  type KeyEventLike,
  type Keybinding,
} from './keybinding';
import type { CommandDescriptor, When } from './types';

const TEXT_KEYS: Readonly<Record<string, string>> = {
  Enter: 'Enter',
  Escape: 'Escape',
  Tab: 'Tab',
  ' ': 'Space',
  Backspace: 'Backspace',
  Delete: 'Delete',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  '+': 'Plus',
};

/** settings.json syntax, e.g. "Shift+Cmd+D" (round-trips through parseKeybinding). */
export function keybindingText(binding: Keybinding): string {
  const parts: string[] = [];
  if (binding.ctrl) parts.push('Ctrl');
  if (binding.alt) parts.push('Alt');
  if (binding.shift) parts.push('Shift');
  if (binding.meta) parts.push('Cmd');
  parts.push(
    TEXT_KEYS[binding.key] ?? (binding.key.length === 1 ? binding.key.toUpperCase() : binding.key),
  );
  return parts.join('+');
}

const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'Fn', 'OS']);
const NAMED = new Set(Object.keys(TEXT_KEYS));

/**
 * The shortcut a key press means, layout-independently for letters and digits (⌥ changes the
 * produced character on macOS). Null for a lone modifier or an unbindable key.
 */
export function bindingFromEvent(event: KeyEventLike): Keybinding | null {
  if (MODIFIER_KEYS.has(event.key)) return null;
  const mods = {
    meta: event.metaKey,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
  };
  const physical = eventCodeKey(event);
  let key: string | null = null;
  if (/^F([1-9]|1[0-9]|20)$/.test(event.key)) key = event.key;
  else if (NAMED.has(event.key)) key = event.key;
  else if (physical !== null) key = physical;
  else if (event.key.length === 1) key = event.key.toLowerCase();
  if (key === null) return null;
  const binding = parseKeybinding(keybindingText({ ...mods, key }));
  return binding;
}

/** Letters, digits and punctuation without ⌘/⌃/⌥ would make typing impossible. */
export function needsModifier(binding: Keybinding): boolean {
  if (binding.meta || binding.ctrl || binding.alt) return false;
  return binding.key.length === 1 || binding.key === ' ';
}

/** Context keys that imply another one (see `currentContext` in the renderer registry). */
const IMPLIES: Readonly<Partial<Record<string, string>>> = { terminalExited: 'terminalFocus' };
/** Keyboard focus is in at most one of these places at a time. */
const EXCLUSIVE_FOCUS = ['terminalFocus', 'explorerFocus'];

function expand(when: When | undefined): Set<string> {
  const set = new Set<string>(when ?? []);
  for (const condition of [...set]) {
    const implied = IMPLIES[condition];
    if (implied) set.add(implied);
  }
  return set;
}

/** Whether two `when` clauses can hold at the same time (no condition contradicts the other). */
export function whenOverlap(a: When | undefined, b: When | undefined): boolean {
  const left = expand(a);
  const right = expand(b);
  for (const condition of right) {
    const opposite = condition.startsWith('!') ? condition.slice(1) : `!${condition}`;
    if (left.has(opposite)) return false;
  }
  const focusA = EXCLUSIVE_FOCUS.filter((key) => left.has(key));
  const focusB = EXCLUSIVE_FOCUS.filter((key) => right.has(key));
  return !focusA.some((key) => focusB.some((other) => other !== key));
}

/** Commands bound to the same keys in overlapping contexts, per binding id. */
export function findConflicts(
  commands: readonly CommandDescriptor[],
  effective: ReadonlyMap<string, readonly Keybinding[]>,
): Map<string, string[]> {
  const byBinding = new Map<string, CommandDescriptor[]>();
  for (const command of commands) {
    for (const binding of effective.get(command.id) ?? []) {
      const id = keybindingId(binding);
      byBinding.set(id, [...(byBinding.get(id) ?? []), command]);
    }
  }
  const conflicts = new Map<string, string[]>();
  for (const [id, bound] of byBinding) {
    const clashing = bound.filter((command) =>
      bound.some((other) => other !== command && whenOverlap(command.when, other.when)),
    );
    if (clashing.length > 1)
      conflicts.set(
        id,
        clashing.map((command) => command.id),
      );
  }
  return conflicts;
}

/** Other commands that `binding` would clash with if given to `commandId`. */
export function conflictsFor(
  commandId: string,
  binding: Keybinding,
  commands: readonly CommandDescriptor[],
  effective: ReadonlyMap<string, readonly Keybinding[]>,
): string[] {
  const command = commands.find((candidate) => candidate.id === commandId);
  const id = keybindingId(binding);
  return commands
    .filter(
      (other) =>
        other.id !== commandId &&
        (effective.get(other.id) ?? []).some((existing) => keybindingId(existing) === id) &&
        whenOverlap(command?.when, other.when),
    )
    .map((other) => other.id);
}

const sameBindings = (a: readonly string[], b: readonly string[]): boolean => {
  const ids = (texts: readonly string[]): string[] =>
    texts.flatMap((text) => {
      const parsed = parseKeybinding(text);
      return parsed ? [keybindingId(parsed)] : [];
    });
  return JSON.stringify(ids(a)) === JSON.stringify(ids(b));
};

/**
 * New overrides with `commandId` bound to `texts`: identical to the defaults removes the
 * override, none becomes `null` (explicitly unbound), one becomes a string, several a list.
 */
export function withBindings(
  overrides: KeybindingOverrides,
  command: CommandDescriptor,
  texts: readonly string[],
): Record<string, string | string[] | null> {
  const next: Record<string, string | string[] | null> = {};
  for (const [id, value] of Object.entries(overrides)) {
    if (id === command.id) continue;
    next[id] = typeof value === 'string' || value === null ? value : [...value];
  }
  if (!sameBindings(texts, command.keybindings))
    next[command.id] =
      texts.length === 0 ? null : texts.length === 1 ? (texts[0] ?? null) : [...texts];
  return next;
}
