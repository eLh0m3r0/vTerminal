/**
 * Keybindings as written in settings.json: modifiers and one key joined by "+", e.g.
 * "Cmd+D", "Shift+Cmd+D", "Alt+Cmd+Left", "Ctrl+Cmd+Up", "Cmd+Plus", "Shift+Cmd+Enter".
 * Modifiers: Cmd|Command|Meta, Ctrl|Control, Alt|Option|Opt, Shift (any order, case-insensitive).
 */

export interface Keybinding {
  readonly meta: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  /** Canonical key: lowercase character ("d", "1", "[", "+") or a KeyboardEvent.key name. */
  readonly key: string;
}

const MODIFIERS: Readonly<Record<string, 'meta' | 'ctrl' | 'alt' | 'shift'>> = {
  cmd: 'meta',
  command: 'meta',
  meta: 'meta',
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  shift: 'shift',
};

const NAMED_KEYS: Readonly<Record<string, string>> = {
  enter: 'Enter',
  return: 'Enter',
  escape: 'Escape',
  esc: 'Escape',
  tab: 'Tab',
  space: ' ',
  backspace: 'Backspace',
  delete: 'Delete',
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
  arrowup: 'ArrowUp',
  arrowdown: 'ArrowDown',
  arrowleft: 'ArrowLeft',
  arrowright: 'ArrowRight',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  plus: '+',
};

const SINGLE_CHARS = /^[a-z0-9=\-[\]\\;',./`]$/;

function canonicalKey(text: string): string | null {
  const lower = text.toLowerCase();
  if (Object.hasOwn(NAMED_KEYS, lower)) return NAMED_KEYS[lower] ?? null;
  if (/^f([1-9]|1[0-9]|20)$/.test(lower)) return lower.toUpperCase();
  if (SINGLE_CHARS.test(lower)) return lower;
  return null;
}

export function parseKeybinding(text: string): Keybinding | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  // "Cmd++" is accepted as an alias of "Cmd+Plus".
  const parts = trimmed.endsWith('++')
    ? [...trimmed.slice(0, -2).split('+'), 'Plus']
    : trimmed.split('+');
  const keyPart = parts.pop();
  if (keyPart === undefined) return null;
  const binding = { meta: false, ctrl: false, alt: false, shift: false };
  for (const part of parts) {
    const modifier = MODIFIERS[part.trim().toLowerCase()];
    if (!modifier || binding[modifier]) return null;
    binding[modifier] = true;
  }
  const key = canonicalKey(keyPart.trim());
  if (key === null) return null;
  return { ...binding, key };
}

export function keybindingId(binding: Keybinding): string {
  return `${binding.ctrl ? 'C' : ''}${binding.alt ? 'A' : ''}${binding.shift ? 'S' : ''}${binding.meta ? 'M' : ''}:${binding.key}`;
}

const DISPLAY_KEYS: Readonly<Record<string, string>> = {
  Enter: '↩',
  Escape: '⎋',
  Tab: '⇥',
  ' ': 'Space',
  Backspace: '⌫',
  Delete: '⌦',
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Home: '↖',
  End: '↘',
  PageUp: '⇞',
  PageDown: '⇟',
};

/** macOS-style label, e.g. "⇧⌘D", "⌥⌘←". */
export function formatKeybinding(binding: Keybinding): string {
  const key = DISPLAY_KEYS[binding.key] ?? binding.key.toUpperCase();
  return `${binding.ctrl ? '⌃' : ''}${binding.alt ? '⌥' : ''}${binding.shift ? '⇧' : ''}${binding.meta ? '⌘' : ''}${key}`;
}

const ACCELERATOR_KEYS: Readonly<Record<string, string>> = {
  Enter: 'Return',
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

/** Electron menu accelerator, e.g. "Shift+Command+D". */
export function toAccelerator(binding: Keybinding): string {
  const parts: string[] = [];
  if (binding.ctrl) parts.push('Control');
  if (binding.alt) parts.push('Alt');
  if (binding.shift) parts.push('Shift');
  if (binding.meta) parts.push('Command');
  parts.push(ACCELERATOR_KEYS[binding.key] ?? binding.key.toUpperCase());
  return parts.join('+');
}

/** The subset of KeyboardEvent needed for matching (keeps this module DOM-free). */
export interface KeyEventLike {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

const CODE_KEYS: Readonly<Record<string, string>> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  NumpadAdd: '+',
  NumpadSubtract: '-',
  NumpadEnter: 'Enter',
};

/** Key as produced by the layout (`event.key`), canonicalised. */
export function eventKey(event: KeyEventLike): string {
  return event.key.length === 1 ? event.key.toLowerCase() : event.key;
}

/**
 * Layout-independent key from the physical position (`event.code`), used as a fallback when no
 * binding matches `event.key` — e.g. ⌥ changes event.key on macOS, Czech layouts produce "é" for
 * the 0 key.
 */
export function eventCodeKey(event: KeyEventLike): string | null {
  const letter = /^Key([A-Z])$/.exec(event.code);
  if (letter?.[1]) return letter[1].toLowerCase();
  const digit = /^(?:Digit|Numpad)([0-9])$/.exec(event.code);
  if (digit?.[1]) return digit[1];
  return CODE_KEYS[event.code] ?? null;
}

/** Ids under which an event can match, most specific first: by produced key, then by position. */
export function eventKeybindingIds(event: KeyEventLike): string[] {
  const mods = {
    meta: event.metaKey,
    ctrl: event.ctrlKey,
    alt: event.altKey,
    shift: event.shiftKey,
  };
  const ids = [keybindingId({ ...mods, key: eventKey(event) })];
  // Shifted punctuation: "Shift+Cmd+[" produces "{"; "Cmd+Plus" on US layouts is Shift+=.
  const fallback = eventCodeKey(event);
  if (fallback !== null) {
    const id = keybindingId({ ...mods, key: fallback });
    if (!ids.includes(id)) ids.push(id);
  }
  if (event.key === '+' && event.shiftKey) {
    ids.push(keybindingId({ ...mods, shift: false, key: '+' }));
  }
  return ids;
}

/**
 * The binding a menu shows: the first one with a modifier (or a function key). A bare ⏎ / ⌫ /
 * arrow only means something where the keyboard focus is (explorer row, exited terminal) and
 * reads as a mistake next to a menu item, so a command bound only to such keys shows none.
 */
export function menuBinding(bindings: readonly Keybinding[] | undefined): Keybinding | undefined {
  return bindings?.find(
    (binding) => binding.meta || binding.ctrl || binding.alt || /^F\d+$/.test(binding.key),
  );
}
