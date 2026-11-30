/**
 * A theme defines every colour the app paints: UI chrome (exposed as CSS variables), the 16 ANSI
 * terminal colours plus terminal specials, and editor syntax colours. Non-colour tokens
 * (spacing, radii, typography) are theme-independent and live in the renderer's tokens.css.
 */
/**
 * Surfaces, from the quietest to the cleanest (docs/DESIGN.md): `sidebar` (both side panels) is a
 * perceptible step darker than `surface` (the work area: terminals, editors, previews); `chrome`
 * (tab bar, title strip, status bar) sits between them; `paneHeader` is a hair off the work area;
 * `elevated` floats above everything (popovers, menus, dialogs).
 */
export interface UiColors {
  /** Work area: panes, terminals, editors. The cleanest surface. */
  readonly surface: string;
  /** Chrome bars: tab bar, title strip, status bar. */
  readonly chrome: string;
  /** Side panels (workspaces, explorer): one step darker (dark themes) or greyer (light) than the work area. */
  readonly sidebar: string;
  /** Popovers, menus, dialogs, find bar. */
  readonly elevated: string;
  readonly paneHeader: string;
  readonly hover: string;
  readonly pressed: string;
  readonly selected: string;
  readonly selectedText: string;
  readonly border: string;
  readonly borderStrong: string;
  readonly divider: string;
  readonly text: string;
  readonly textMuted: string;
  readonly textFaint: string;
  readonly accent: string;
  readonly accentText: string;
  readonly accentSoft: string;
  readonly focusRing: string;
  readonly danger: string;
  readonly warning: string;
  readonly success: string;
  readonly info: string;
  readonly dropZone: string;
  readonly dropZoneBorder: string;
  readonly scrollbar: string;
  readonly scrollbarHover: string;
  readonly shadow: string;
  readonly backdrop: string;
  readonly inputBackground: string;
}

/** Workspace colour swatches; keys are persisted in state.json. */
export const WORKSPACE_COLORS = [
  'blue',
  'teal',
  'green',
  'yellow',
  'orange',
  'red',
  'pink',
  'purple',
  'gray',
] as const;
export type WorkspaceColor = (typeof WORKSPACE_COLORS)[number];

export interface TerminalColors {
  readonly foreground: string;
  readonly background: string;
  readonly cursor: string;
  readonly cursorAccent: string;
  readonly selectionBackground: string;
  readonly selectionInactiveBackground: string;
  /** Find-in-terminal highlights; must be opaque #rrggbb (xterm decoration requirement). */
  readonly findMatchBackground: string;
  readonly findActiveMatchBackground: string;
  readonly black: string;
  readonly red: string;
  readonly green: string;
  readonly yellow: string;
  readonly blue: string;
  readonly magenta: string;
  readonly cyan: string;
  readonly white: string;
  readonly brightBlack: string;
  readonly brightRed: string;
  readonly brightGreen: string;
  readonly brightYellow: string;
  readonly brightBlue: string;
  readonly brightMagenta: string;
  readonly brightCyan: string;
  readonly brightWhite: string;
}

export interface SyntaxColors {
  readonly keyword: string;
  readonly string: string;
  readonly number: string;
  readonly comment: string;
  readonly function: string;
  readonly variable: string;
  readonly type: string;
  readonly constant: string;
  readonly operator: string;
  readonly punctuation: string;
  readonly tag: string;
  readonly attribute: string;
  readonly property: string;
  readonly regexp: string;
  readonly heading: string;
  readonly link: string;
  readonly invalid: string;
}

export type ThemeKind = 'dark' | 'light';

export interface Theme {
  readonly id: string;
  /** Proper name of the palette; not translated. */
  readonly name: string;
  readonly kind: ThemeKind;
  readonly ui: UiColors;
  readonly workspace: Readonly<Record<WorkspaceColor, string>>;
  readonly terminal: TerminalColors;
  readonly syntax: SyntaxColors;
}
