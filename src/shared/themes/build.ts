/**
 * Builds a complete theme from a compact seed: a few surfaces, text levels, an accent, semantic
 * colours, the terminal palette and syntax colours. Every translucent UI token (hover, borders,
 * selection, drop zones, …) is derived consistently, and text tokens are nudged until they meet
 * WCAG AA on every surface they are drawn on — so well-known palettes stay recognisable while the
 * app stays readable. Used by the built-in themes and by the theme importers.
 */
import {
  alpha,
  composite,
  contrastRatio,
  ensureContrast,
  isDark,
  lightness,
  mix,
  readableOn,
} from './color';
import { SYNTAX_COLOR_KEYS } from './tokens';
import type {
  SyntaxColors,
  TerminalColors,
  Theme,
  ThemeKind,
  UiColors,
  WorkspaceColor,
} from './types';

/** ANSI 0–15: black, red, green, yellow, blue, magenta, cyan, white, then the bright variants. */
export type AnsiPalette = readonly [
  string, string, string, string, string, string, string, string,
  string, string, string, string, string, string, string, string,
]; // prettier-ignore

export interface ThemeSeed {
  readonly id: string;
  readonly name: string;
  readonly kind: ThemeKind;
  /** Work area (panes). */
  readonly surface: string;
  /**
   * The palette's chrome colour. When it is a perceptible step darker than `surface` it becomes
   * the side panels; otherwise those are derived (see {@link deriveSurfaces}).
   */
  readonly chrome: string;
  /** Side panels, when the palette names them explicitly. */
  readonly sidebar?: string;
  /** Popovers, menus, dialogs. */
  readonly elevated: string;
  readonly paneHeader?: string;
  readonly divider?: string;
  readonly text: string;
  readonly textMuted: string;
  readonly textFaint: string;
  readonly accent: string;
  readonly danger: string;
  readonly warning: string;
  readonly success: string;
  readonly info: string;
  readonly terminal: {
    readonly foreground: string;
    readonly background?: string;
    readonly cursor?: string;
    readonly cursorAccent?: string;
    readonly selection?: string;
    readonly ansi: AnsiPalette;
  };
  readonly syntax: SyntaxColors;
  readonly workspace?: Partial<Readonly<Record<WorkspaceColor, string>>>;
}

const AA = 4.5;
const LARGE = 3;

/** Nudges `color` until it reaches `ratio` on every background. */
function readableOnAll(color: string, backgrounds: readonly string[], ratio: number): string {
  let result = color;
  for (let pass = 0; pass < 3; pass += 1) {
    for (const background of backgrounds) result = ensureContrast(result, background, ratio);
  }
  return result;
}

/** The strongest mix of `tint` into `base` (≤ `amount`) that keeps `text` readable on it. */
function readableTint(base: string, tint: string, amount: number, text: string): string {
  for (let step = amount; step > 0; step -= 0.05) {
    const candidate = mix(base, tint, step);
    if (contrastRatio(text, candidate) >= AA) return candidate;
  }
  return mix(base, tint, 0.05);
}

/**
 * Every ANSI colour stays readable as text on the terminal background (≥ 3:1, nudged towards
 * black or white otherwise) — except black on a dark theme, which programs use as a background
 * colour. Light palettes such as Solarized Light put "white" at the background's own lightness,
 * which made `\e[97m` text invisible.
 */
export const ANSI_MIN_CONTRAST = 3;

type AnsiNames = ReturnType<typeof ansiNames>;

function legibleAnsi(ansi: AnsiNames, background: string, dark: boolean): AnsiNames {
  const out = { ...ansi };
  for (const key of Object.keys(out) as (keyof AnsiNames)[]) {
    if (dark && key === 'black') continue;
    out[key] = ensureContrast(out[key], background, ANSI_MIN_CONTRAST);
  }
  return out;
}

function ansiNames(
  ansi: AnsiPalette,
): Pick<
  TerminalColors,
  | 'black'
  | 'red'
  | 'green'
  | 'yellow'
  | 'blue'
  | 'magenta'
  | 'cyan'
  | 'white'
  | 'brightBlack'
  | 'brightRed'
  | 'brightGreen'
  | 'brightYellow'
  | 'brightBlue'
  | 'brightMagenta'
  | 'brightCyan'
  | 'brightWhite'
> {
  const [
    black, red, green, yellow, blue, magenta, cyan, white,
    brightBlack, brightRed, brightGreen, brightYellow, brightBlue, brightMagenta, brightCyan,
    brightWhite,
  ] = ansi; // prettier-ignore
  return {
    black,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white,
    brightBlack,
    brightRed,
    brightGreen,
    brightYellow,
    brightBlue,
    brightMagenta,
    brightCyan,
    brightWhite,
  };
}

/**
 * The surface hierarchy in perceived lightness (CIE L*): the side panels are at least
 * `SIDEBAR_MIN_STEP` below the work area (the theme test's floor); a palette's chrome between
 * `SIDEBAR_MIN_STEP + 0.5` and `SIDEBAR_MAX_STEP` below is used as it is, anything else is
 * stepped to `SIDEBAR_STEP`. The chrome bars sit `CHROME_POSITION` of the way from the side
 * panels to the work area.
 */
export const SIDEBAR_MIN_STEP = 2.5;
const SIDEBAR_STEP = 4;
const SIDEBAR_MAX_STEP = 9;
const CHROME_POSITION = 0.6;

export interface Surfaces {
  readonly sidebar: string;
  readonly chrome: string;
  readonly paneHeader: string;
}

/** `base` darkened (towards black, keeping its hue) until it is `step` L* below `reference`. */
function stepBelow(base: string, reference: string, step: number): string {
  const target = lightness(reference) - step;
  let candidate = base;
  for (let amount = 0.01; amount <= 0.6 && lightness(candidate) > target; amount += 0.01)
    candidate = mix(base, '#000000', amount);
  return candidate;
}

/**
 * Side panels, chrome bars and pane headers from a palette's work area and chrome colour, for
 * dark and light themes alike: the side panels are the palette's own chrome when that is already
 * a perceptible (not glaring) step darker than the work area, else that chrome (or, when it is
 * lighter, the work area) stepped down; the chrome bars sit between the two; pane headers are a
 * hair off the work area.
 */
export function deriveSurfaces(
  surface: string,
  chrome: string,
  explicit: { readonly sidebar?: string; readonly paneHeader?: string } = {},
): Surfaces {
  const step = lightness(surface) - lightness(chrome);
  const sidebar =
    explicit.sidebar ??
    (step >= SIDEBAR_MIN_STEP + 0.5 && step <= SIDEBAR_MAX_STEP
      ? chrome
      : step > SIDEBAR_MAX_STEP
        ? mix(surface, chrome, SIDEBAR_STEP / step)
        : stepBelow(step > 0 ? chrome : surface, surface, SIDEBAR_STEP));
  const bars = mix(sidebar, surface, CHROME_POSITION);
  return {
    sidebar,
    chrome: bars,
    paneHeader: explicit.paneHeader ?? mix(surface, bars, 0.35),
  };
}

export function buildTheme(seed: ThemeSeed): Theme {
  const dark = seed.kind === 'dark';
  const { sidebar, chrome, paneHeader } = deriveSurfaces(seed.surface, seed.chrome, {
    ...(seed.sidebar ? { sidebar: seed.sidebar } : {}),
    ...(seed.paneHeader ? { paneHeader: seed.paneHeader } : {}),
  });
  const surfaces = [seed.surface, chrome, sidebar, seed.elevated, paneHeader];
  const text = readableOnAll(seed.text, surfaces, AA + 0.1);
  const textMuted = readableOnAll(seed.textMuted, surfaces, AA + 0.1);
  // Faint text still carries information (status bar, hints, counts): AA like the rest.
  const textFaint = readableOnAll(seed.textFaint, surfaces, AA + 0.1);

  const ink = dark ? '#ffffff' : '#000000';
  // Accent: light themes put white text on it, dark themes dark text.
  const darkInk = mix(sidebar, '#000000', 0.5);
  const accent = dark
    ? ensureContrast(seed.accent, darkInk, AA + 0.1)
    : ensureContrast(seed.accent, '#ffffff', AA + 0.1);
  const accentText = dark ? readableOn(accent, darkInk, '#ffffff') : '#ffffff';

  // Selection is structure, not state: a neutral step (the accent marks focus and state only).
  const selected = alpha(ink, dark ? 0.085 : 0.07);
  const selectedText = readableOnAll(
    text,
    surfaces.map((surface) => composite(selected, surface)),
    AA + 0.1,
  );
  const semantic = (color: string): string => readableOnAll(color, surfaces, LARGE + 0.1);

  const ui: UiColors = {
    surface: seed.surface,
    chrome,
    sidebar,
    elevated: seed.elevated,
    paneHeader,
    hover: alpha(ink, dark ? 0.055 : 0.045),
    pressed: alpha(ink, dark ? 0.09 : 0.08),
    selected,
    selectedText,
    border: alpha(ink, dark ? 0.08 : 0.09),
    borderStrong: alpha(ink, dark ? 0.14 : 0.16),
    divider: seed.divider ?? mix(sidebar, '#000000', dark ? 0.3 : 0.1),
    text,
    textMuted,
    textFaint,
    accent,
    accentText,
    accentSoft: alpha(accent, dark ? 0.15 : 0.11),
    focusRing: alpha(accent, dark ? 0.8 : 0.65),
    danger: semantic(seed.danger),
    warning: semantic(seed.warning),
    success: semantic(seed.success),
    info: semantic(seed.info),
    dropZone: alpha(accent, dark ? 0.16 : 0.1),
    dropZoneBorder: alpha(accent, dark ? 0.7 : 0.6),
    scrollbar: alpha(ink, dark ? 0.14 : 0.16),
    scrollbarHover: alpha(ink, dark ? 0.24 : 0.28),
    shadow: dark ? 'rgba(0, 0, 0, 0.45)' : 'rgba(15, 20, 30, 0.16)',
    backdrop: dark ? 'rgba(0, 0, 0, 0.35)' : 'rgba(0, 0, 0, 0.18)',
    inputBackground: dark ? alpha('#ffffff', 0.06) : mix(seed.elevated, '#ffffff', 0.6),
  };

  const t = seed.terminal;
  const background = t.background ?? seed.surface;
  const foreground = ensureContrast(t.foreground, background, AA + 0.1);
  const ansi = legibleAnsi(ansiNames(t.ansi), background, dark);
  const selection = t.selection ?? alpha(accent, dark ? 0.32 : 0.22);
  const terminal: TerminalColors = {
    foreground,
    background,
    cursor: t.cursor ?? foreground,
    cursorAccent: t.cursorAccent ?? background,
    selectionBackground: selection,
    selectionInactiveBackground: alpha(selection, dark ? 0.18 : 0.12),
    findMatchBackground: readableTint(background, accent, dark ? 0.3 : 0.25, foreground),
    findActiveMatchBackground: readableTint(
      background,
      seed.warning,
      dark ? 0.45 : 0.5,
      foreground,
    ),
    ...ansi,
  };

  const syntax = {} as Record<keyof SyntaxColors, string>;
  for (const key of SYNTAX_COLOR_KEYS) {
    syntax[key] = ensureContrast(
      seed.syntax[key],
      seed.surface,
      key === 'comment' ? LARGE + 0.1 : AA + 0.1,
    );
  }

  const swatch = (color: string): string => semantic(color);
  const bright = dark;
  const workspace: Record<WorkspaceColor, string> = {
    blue: swatch(seed.workspace?.blue ?? (bright ? ansi.brightBlue : ansi.blue)),
    teal: swatch(seed.workspace?.teal ?? (bright ? ansi.brightCyan : ansi.cyan)),
    green: swatch(seed.workspace?.green ?? (bright ? ansi.brightGreen : ansi.green)),
    yellow: swatch(seed.workspace?.yellow ?? (bright ? ansi.brightYellow : ansi.yellow)),
    orange: swatch(seed.workspace?.orange ?? mix(ansi.red, ansi.yellow, 0.5)),
    red: swatch(seed.workspace?.red ?? (bright ? ansi.brightRed : ansi.red)),
    pink: swatch(seed.workspace?.pink ?? mix(ansi.magenta, ansi.red, 0.35)),
    purple: swatch(seed.workspace?.purple ?? (bright ? ansi.brightMagenta : ansi.magenta)),
    gray: swatch(seed.workspace?.gray ?? seed.textFaint),
  };

  return {
    id: seed.id,
    name: seed.name,
    kind: seed.kind,
    ui,
    workspace,
    terminal,
    syntax,
  };
}

/**
 * A theme from outside the code (custom, imported, saved before a token existed) with every
 * optional UI token filled in from the rest of its palette.
 */
export function completeTheme(
  theme: Omit<Theme, 'ui'> & { readonly ui: Omit<UiColors, 'sidebar'> & { sidebar?: string } },
): Theme {
  if (theme.ui.sidebar !== undefined) return theme as Theme;
  const { sidebar } = deriveSurfaces(theme.ui.surface, theme.ui.chrome);
  return { ...theme, ui: { ...theme.ui, sidebar } };
}

/** Light or dark, judged by the background. */
export function kindOf(background: string): ThemeKind {
  return isDark(background) ? 'dark' : 'light';
}
