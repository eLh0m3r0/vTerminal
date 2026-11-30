/**
 * Runtime lists of every theme token (the theme editor, the importer, the JSON schema and the
 * completeness test iterate them). The compile-time checks below fail when a token is added to
 * the interfaces in ./types but not here.
 */
import type { SyntaxColors, TerminalColors, UiColors } from './types';
import { WORKSPACE_COLORS } from './types';

export const UI_COLOR_KEYS = [
  'surface',
  'chrome',
  'sidebar',
  'elevated',
  'paneHeader',
  'hover',
  'pressed',
  'selected',
  'selectedText',
  'border',
  'borderStrong',
  'divider',
  'text',
  'textMuted',
  'textFaint',
  'accent',
  'accentText',
  'accentSoft',
  'focusRing',
  'danger',
  'warning',
  'success',
  'info',
  'dropZone',
  'dropZoneBorder',
  'scrollbar',
  'scrollbarHover',
  'shadow',
  'backdrop',
  'inputBackground',
] as const satisfies readonly (keyof UiColors)[];

export const TERMINAL_COLOR_KEYS = [
  'foreground',
  'background',
  'cursor',
  'cursorAccent',
  'selectionBackground',
  'selectionInactiveBackground',
  'findMatchBackground',
  'findActiveMatchBackground',
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const satisfies readonly (keyof TerminalColors)[];

/** The 16 ANSI colours in index order (0–15). */
export const ANSI_KEYS = TERMINAL_COLOR_KEYS.slice(8) as readonly (keyof TerminalColors)[];

/**
 * Editor syntax token set (consumed by the editor's CodeMirror highlight style, M2b). Each key is
 * also a CSS variable `--syntax-<kebab-key>`; see docs/ARCHITECTURE.md "Themes" for the mapping to
 * Lezer highlight tags.
 */
export const SYNTAX_COLOR_KEYS = [
  'keyword',
  'string',
  'number',
  'comment',
  'function',
  'variable',
  'type',
  'constant',
  'operator',
  'punctuation',
  'tag',
  'attribute',
  'property',
  'regexp',
  'heading',
  'link',
  'invalid',
] as const satisfies readonly (keyof SyntaxColors)[];

export const WORKSPACE_COLOR_KEYS = WORKSPACE_COLORS;

type Missing<K, L extends readonly unknown[]> = Exclude<K, L[number]>;
const complete: [
  Missing<keyof UiColors, typeof UI_COLOR_KEYS>,
  Missing<keyof TerminalColors, typeof TERMINAL_COLOR_KEYS>,
  Missing<keyof SyntaxColors, typeof SYNTAX_COLOR_KEYS>,
] extends [never, never, never]
  ? true
  : false = true;
export const TOKEN_LISTS_COMPLETE = complete;

/** Tokens that must be opaque `#rrggbb` (xterm.js decorations need opaque colours). */
export const OPAQUE_TERMINAL_KEYS: readonly (keyof TerminalColors)[] = [
  'findMatchBackground',
  'findActiveMatchBackground',
];

/**
 * UI tokens a custom or imported theme may leave out (themes saved before they existed): they are
 * derived from the rest of the palette (`completeTheme` in ./build).
 */
export const OPTIONAL_UI_KEYS: readonly (keyof UiColors)[] = ['sidebar'];

export type ThemeTokenGroup = 'ui' | 'terminal' | 'syntax' | 'workspace';
