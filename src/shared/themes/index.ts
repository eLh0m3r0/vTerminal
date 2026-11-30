/**
 * Built-in themes. The default pair is always here; the other palettes live in `./catalog`
 * (one file each, one line there), which registers them when it is imported — main imports it
 * at startup, the renderer loads it lazily (initial chunk budget) before a selected built-in
 * theme outside the pair is needed, and the settings/palette chunks import it directly.
 */
import type { Theme, ThemeKind } from './types';
import { vterminalDark } from './vterminalDark';
import { vterminalLight } from './vterminalLight';

export * from './types';

/** Ids of every built-in theme in display order (the themes themselves may still be loading). */
export const BUILT_IN_THEME_IDS = [
  'vterminal-dark',
  'vterminal-light',
  'catppuccin-mocha',
  'catppuccin-latte',
  'tokyo-night',
  'dracula',
  'nord',
  'gruvbox-dark',
  'gruvbox-light',
  'solarized-dark',
  'solarized-light',
  'one-dark',
  'rose-pine',
  'rose-pine-dawn',
  'github-dark',
  'github-light',
] as const;

let registered: readonly Theme[] = [vterminalDark, vterminalLight];

/** The built-in themes loaded so far, in display order. */
export function builtInThemes(): readonly Theme[] {
  return registered;
}

export function registerBuiltInThemes(themes: readonly Theme[]): void {
  const byId = new Map([...registered, ...themes].map((theme) => [theme.id, theme]));
  const order = (id: string): number => {
    const index = (BUILT_IN_THEME_IDS as readonly string[]).indexOf(id);
    return index === -1 ? BUILT_IN_THEME_IDS.length : index;
  };
  registered = [...byId.values()].sort((a, b) => order(a.id) - order(b.id));
}

/** Whether every built-in theme is loaded (see `./catalog`). */
export function builtInCatalogLoaded(): boolean {
  return registered.length === BUILT_IN_THEME_IDS.length;
}

export const DEFAULT_THEME_IDS: Readonly<Record<ThemeKind, string>> = {
  dark: vterminalDark.id,
  light: vterminalLight.id,
};

export type ColorScheme = 'system' | ThemeKind;

export interface ThemeSelection {
  readonly colorScheme: ColorScheme;
  readonly darkTheme: string;
  readonly lightTheme: string;
}

/**
 * Resolves the active theme. An unknown id or an id whose kind does not match the slot falls
 * back to the built-in default of that kind.
 */
export function resolveTheme(
  selection: ThemeSelection,
  systemPrefersDark: boolean,
  themes: readonly Theme[] = builtInThemes(),
): Theme {
  const kind: ThemeKind =
    selection.colorScheme === 'system'
      ? systemPrefersDark
        ? 'dark'
        : 'light'
      : selection.colorScheme;
  const wanted = kind === 'dark' ? selection.darkTheme : selection.lightTheme;
  const found = themes.find((theme) => theme.id === wanted && theme.kind === kind);
  if (found) return found;
  const fallback = themes.find((theme) => theme.id === DEFAULT_THEME_IDS[kind]);
  return fallback ?? (kind === 'dark' ? vterminalDark : vterminalLight);
}

const kebab = (name: string): string => name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`);

/** CSS custom properties for a theme: `--color-<ui key>` and `--workspace-<colour>`. */
export function themeCssVariables(theme: Theme): Record<string, string> {
  const vars: Record<string, string> = {};
  const groups: readonly [string, Readonly<Record<string, string>>][] = [
    ['--color-', { ...theme.ui }],
    ['--workspace-', theme.workspace],
    ['--syntax-', { ...theme.syntax }],
  ];
  for (const [prefix, colors] of groups) {
    for (const [key, value] of Object.entries(colors)) vars[`${prefix}${kebab(key)}`] = value;
  }
  // The terminal area is painted with the terminal palette, which a theme may set apart from ui.surface.
  vars['--terminal-background'] = theme.terminal.background;
  vars['--terminal-foreground'] = theme.terminal.foreground;
  return vars;
}
