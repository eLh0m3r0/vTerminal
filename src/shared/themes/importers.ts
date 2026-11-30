/**
 * Theme import/export (SPEC §8, §14 P1): vTerminal theme JSON, Ghostty theme files and iTerm2
 * `.itermcolors` property lists. Terminal-only formats become a complete theme through
 * {@link themeFromTerminalColors}, which derives UI and syntax colours from the palette.
 */
import { parse as parseSchema, formatIssues } from '../schema';
import { type AnsiPalette, buildTheme, kindOf } from './build';
import { formatColor, isDark, mix, parseColor, toHex } from './color';
import { CUSTOM_THEME_PREFIX, themeSchema } from './schema';
import type { Theme } from './types';

export class ThemeImportError extends Error {
  constructor(
    readonly reason: 'unrecognised' | 'invalid' | 'incomplete',
    message: string,
  ) {
    super(message);
    this.name = 'ThemeImportError';
  }
}

export const THEME_FILE_FORMAT = 1;
export const MAX_THEME_FILE_BYTES = 1024 * 1024;

/** Lowercase, dash-separated id fragment of a display name. */
export function slug(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return base || 'theme';
}

/** A custom-theme id derived from `name` that is not in `taken`. */
export function uniqueThemeId(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = `${CUSTOM_THEME_PREFIX}${slug(name)}`;
  if (!used.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}-${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

/** A display name derived from `name` that is not in `taken` ("Nord copy", "Nord copy 2"). */
export function uniqueThemeName(name: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  if (!used.has(name)) return name;
  for (let n = 2; ; n += 1) {
    const candidate = `${name} ${n}`;
    if (!used.has(candidate)) return candidate;
  }
}

export interface TerminalColorSet {
  readonly name: string;
  readonly foreground: string;
  readonly background: string;
  readonly ansi: AnsiPalette;
  readonly cursor?: string;
  readonly cursorText?: string;
  readonly selection?: string;
}

/** A full theme from nothing but terminal colours (Ghostty / iTerm2 imports). */
export function themeFromTerminalColors(colors: TerminalColorSet, id: string): Theme {
  const { background: bg, foreground: fg, ansi } = colors;
  const kind = kindOf(bg);
  const dark = kind === 'dark';
  const [, red, green, yellow, blue, magenta, cyan, , brightBlack, , , brightYellow, brightBlue, , brightCyan] =
    ansi; // prettier-ignore
  const accent = dark ? brightBlue : blue;
  return buildTheme({
    id,
    name: colors.name,
    kind,
    surface: bg,
    chrome: mix(bg, '#000000', dark ? 0.18 : 0.04),
    elevated: mix(bg, '#ffffff', dark ? 0.07 : 0.5),
    text: fg,
    textMuted: mix(fg, bg, 0.28),
    textFaint: mix(fg, bg, 0.48),
    accent,
    danger: red,
    warning: yellow,
    success: green,
    info: cyan,
    terminal: {
      foreground: fg,
      background: bg,
      ...(colors.cursor ? { cursor: colors.cursor } : {}),
      ...(colors.cursorText ? { cursorAccent: colors.cursorText } : {}),
      ...(colors.selection ? { selection: colors.selection } : {}),
      ansi,
    },
    syntax: {
      keyword: magenta,
      string: green,
      number: mix(red, yellow, 0.5),
      comment: brightBlack,
      function: blue,
      variable: fg,
      type: cyan,
      constant: brightYellow,
      operator: brightCyan,
      punctuation: mix(fg, bg, 0.25),
      tag: red,
      attribute: yellow,
      property: brightBlue,
      regexp: cyan,
      heading: accent,
      link: blue,
      invalid: red,
    },
  });
}

function hexColor(text: string): string | null {
  const value = text.trim();
  const color = parseColor(/^[0-9a-f]{6}$/i.test(value) ? `#${value}` : value);
  return color ? toHex(color) : null;
}

function requirePalette(ansi: (string | undefined)[], what: string): AnsiPalette {
  const missing = ansi.flatMap((value, index) => (value ? [] : [index]));
  if (missing.length > 0)
    throw new ThemeImportError(
      'incomplete',
      `${what}: missing palette entries ${missing.join(', ')}`,
    );
  return ansi as unknown as AnsiPalette;
}

/** Ghostty theme file: `palette = N=#rrggbb`, `background = …`, `foreground = …`, … */
export function parseGhosttyTheme(text: string, name: string, id: string): Theme {
  const ansi: (string | undefined)[] = Array.from({ length: 16 }, () => undefined);
  const values = new Map<string, string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (key === 'palette') {
      const match = /^(\d{1,3})\s*=\s*(.+)$/.exec(value);
      const index = Number(match?.[1]);
      const color = match?.[2] ? hexColor(match[2]) : null;
      if (match && index < 16 && color) ansi[index] = color;
      continue;
    }
    const color = hexColor(value);
    if (color) values.set(key, color);
  }
  const background = values.get('background');
  const foreground = values.get('foreground');
  if (!background || !foreground || ansi.every((entry) => entry === undefined))
    throw new ThemeImportError(
      'unrecognised',
      'not a Ghostty theme (needs background, foreground and palette)',
    );
  const cursor = values.get('cursor-color');
  const cursorText = values.get('cursor-text');
  const selection = values.get('selection-background');
  return themeFromTerminalColors(
    {
      name,
      background,
      foreground,
      ansi: requirePalette(ansi, 'Ghostty theme'),
      ...(cursor ? { cursor } : {}),
      ...(cursorText ? { cursorText } : {}),
      ...(selection ? { selection } : {}),
    },
    id,
  );
}

/** Minimal reader for the `<dict>` structure of an .itermcolors property list. */
function itermDicts(text: string): Map<string, Map<string, string>> {
  const result = new Map<string, Map<string, string>>();
  const entry = /<key>([^<]+)<\/key>\s*<dict>([\s\S]*?)<\/dict>/g;
  for (const match of text.matchAll(entry)) {
    const fields = new Map<string, string>();
    const field = /<key>([^<]+)<\/key>\s*<(real|integer|string)>([^<]*)<\/\2>/g;
    for (const inner of (match[2] ?? '').matchAll(field))
      fields.set(inner[1] ?? '', inner[3] ?? '');
    result.set((match[1] ?? '').trim(), fields);
  }
  return result;
}

function itermColor(fields: Map<string, string> | undefined): string | null {
  if (!fields) return null;
  const component = (name: string): number | null => {
    const value = Number(fields.get(`${name} Component`));
    return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : null;
  };
  const [r, g, b] = [component('Red'), component('Green'), component('Blue')];
  if (r === null || g === null || b === null) return null;
  const a = component('Alpha') ?? 1;
  return formatColor({ r: r * 255, g: g * 255, b: b * 255, a });
}

export function parseItermColors(text: string, name: string, id: string): Theme {
  if (!text.includes('<plist') || !text.includes('Ansi 0 Color'))
    throw new ThemeImportError('unrecognised', 'not an iTerm2 colour preset');
  const dicts = itermDicts(text);
  const ansi = Array.from({ length: 16 }, (_, index) => {
    const color = itermColor(dicts.get(`Ansi ${index} Color`));
    return color === null ? undefined : toHex(parseColor(color) ?? { r: 0, g: 0, b: 0, a: 1 });
  });
  const background = itermColor(dicts.get('Background Color'));
  const foreground = itermColor(dicts.get('Foreground Color'));
  if (!background || !foreground)
    throw new ThemeImportError('incomplete', 'iTerm2 preset without background or foreground');
  const cursor = itermColor(dicts.get('Cursor Color'));
  const cursorText = itermColor(dicts.get('Cursor Text Color'));
  const selection = itermColor(dicts.get('Selection Color'));
  const opaque = (color: string): string => toHex(parseColor(color) ?? { r: 0, g: 0, b: 0, a: 1 });
  return themeFromTerminalColors(
    {
      name,
      background: opaque(background),
      foreground: opaque(foreground),
      ansi: requirePalette(ansi, 'iTerm2 preset'),
      ...(cursor ? { cursor: opaque(cursor) } : {}),
      ...(cursorText ? { cursorText: opaque(cursorText) } : {}),
      ...(selection ? { selection } : {}),
    },
    id,
  );
}

/** vTerminal theme JSON (as written by {@link exportThemeJson}). */
export function parseThemeJson(text: string, id: string): Theme {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ThemeImportError(
      'unrecognised',
      `not JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (typeof raw !== 'object' || raw === null || !('ui' in raw) || !('terminal' in raw))
    throw new ThemeImportError('unrecognised', 'not a vTerminal theme');
  const result = parseSchema(themeSchema, { ...raw, id });
  if (!result.ok) throw new ThemeImportError('invalid', formatIssues(result.issues));
  const theme = result.value;
  // Keep the kind honest: a "dark" theme with a light background would be picked for the wrong slot.
  return { ...theme, kind: isDark(theme.terminal.background) ? 'dark' : 'light' };
}

/** Ghostty and iTerm2 files name the theme by their file name: without folder and extension. */
export function themeNameFromFile(fileName: string): string {
  return fileName
    .replace(/^.*[\\/]/, '')
    .replace(/\.(json|itermcolors|conf|theme|ghostty|toml|txt)$/i, '')
    .trim();
}

/**
 * Imports a theme file, recognising the format from its content (and name). `takenIds` /
 * `takenNames` keep the new theme distinct from the existing ones.
 */
export function importTheme(
  fileName: string,
  text: string,
  takenIds: Iterable<string>,
  takenNames: Iterable<string>,
): Theme {
  const base = themeNameFromFile(fileName);
  const trimmed = text.trimStart();
  let theme: Theme;
  const provisional = 'custom-import';
  if (trimmed.startsWith('{')) theme = parseThemeJson(text, provisional);
  else if (trimmed.startsWith('<?xml') || trimmed.startsWith('<plist'))
    theme = parseItermColors(text, base || 'iTerm2', provisional);
  else theme = parseGhosttyTheme(text, base || 'Ghostty', provisional);
  const name = uniqueThemeName(theme.name, takenNames);
  return { ...theme, name, id: uniqueThemeId(name, takenIds) };
}

export function exportThemeJson(theme: Theme): string {
  const { id: _id, ...rest } = theme;
  return `${JSON.stringify({ vterminalTheme: THEME_FILE_FORMAT, ...rest }, null, 2)}\n`;
}
