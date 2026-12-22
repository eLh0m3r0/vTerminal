/** Pure mapping of appearance settings to CSS variables and data attributes (see ./appearance). */
import type { Settings } from '@shared/settings';

/**
 * The interface at its default size (body text 13 px, as macOS) in roomy rows: text never under
 * 12 px, rows a good deal taller than their text (the "cozy" density, docs/DESIGN.md), controls
 * at least 24 px to hit. Everything scales with Settings › Appearance › Interface size (View ›
 * Zoom In/Out Interface).
 */
/** The size the scales below are written for (13 px body text). */
const BASE_UI_SIZE = 13;
/** The default interface size: the macOS body size, in rows that breathe. */
export const DEFAULT_UI_SIZE = 13;
/** Nothing a user must read is drawn smaller, at any interface size. */
const MIN_TEXT = 12;
const TEXT_SCALE = { '2xs': 12, xs: 12, sm: 12.5, md: 13, lg: 15, xl: 18 } as const;
const SPACE_SCALE = [2, 4, 6, 8, 10, 12, 16, 20, 24, 32] as const;
const METRICS = {
  // Comfortable (default): rows ≈ 2.3 × the text size.
  comfortable: {
    'titlebar-height': 40,
    'pane-header-height': 28,
    'status-bar-height': 28,
    'sidebar-row-height': 30,
    'tab-height': 32,
    'rail-width': 54,
    'control-sm': 24,
    'control-md': 28,
  },
  // Compact stays tighter, but every row still fits its (readable) text.
  compact: {
    'titlebar-height': 38,
    'pane-header-height': 24,
    'status-bar-height': 24,
    'sidebar-row-height': 25,
    'tab-height': 28,
    'rail-width': 50,
    'control-sm': 22,
    'control-md': 26,
  },
} as const;
const SYSTEM_UI_FONT =
  "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Helvetica Neue', sans-serif";

/** Interface size presets (Settings › Appearance) in px of body text. */
export const UI_SIZE_PRESETS = { small: 12, default: DEFAULT_UI_SIZE, large: 15 } as const;

const halfPx = (value: number): number => Math.round(value * 2) / 2;
const half = (value: number): string => `${halfPx(value)}px`;

/** Buttons in the workspaces sidebar's action bar (ActionBar.tsx), all always shown. */
export const ACTION_BAR_BUTTONS = 6;

/**
 * The narrowest the workspaces sidebar may be at these settings: its stored minimum, or wider
 * when the interface size needs it for every action bar button (`.action-bar` in sidebar.css:
 * buttons of `--control-md`, `--space-1` apart, `--space-2` padding, the 1 px border).
 */
export function leftSidebarMinWidth(values: Settings, storedMin: number): number {
  const scale = values['appearance.uiFontSize'] / BASE_UI_SIZE;
  const button = Math.round(METRICS[values['appearance.density']]['control-md'] * scale);
  const gap = halfPx(SPACE_SCALE[1] * scale);
  const padding = halfPx(SPACE_SCALE[2] * scale);
  const needed = ACTION_BAR_BUTTONS * button + (ACTION_BAR_BUTTONS - 1) * gap + 2 * padding + 1;
  return Math.max(storedMin, Math.ceil(needed));
}

/** `--traffic-lights-width` in tokens.css (window controls do not scale). */
const TRAFFIC_LIGHTS_WIDTH = 78;

/** Buttons in the explorer's header (RightSidebar.tsx), all always shown. */
export const EXPLORER_TOOLS = 7;

/**
 * The narrowest the explorer's sidebar may be at these settings: its stored minimum, or wider
 * when its header needs it (`.right-sidebar__header` in explorer.css: buttons of `--control-sm`,
 * `--space-0` apart, after the title's `--space-2` gap; `--space-5` and `--space-2` padding, the
 * 1 px border). On the left side of the window the traffic lights take the leading padding.
 */
export function rightSidebarMinWidth(values: Settings, storedMin: number): number {
  const scale = values['appearance.uiFontSize'] / BASE_UI_SIZE;
  const button = Math.round(METRICS[values['appearance.density']]['control-sm'] * scale);
  const space = (step: 0 | 2 | 5): number => halfPx(SPACE_SCALE[step] * scale);
  const leading = values['appearance.workspacesSide'] === 'right' ? TRAFFIC_LIGHTS_WIDTH : space(5);
  const needed =
    leading + EXPLORER_TOOLS * button + (EXPLORER_TOOLS - 1) * space(0) + 2 * space(2) + 1;
  return Math.max(storedMin, Math.ceil(needed));
}

export function appearanceVariables(values: Settings): Record<string, string> {
  const vars: Record<string, string> = {};
  const scale = values['appearance.uiFontSize'] / BASE_UI_SIZE;
  vars['--ui-scale'] = String(Math.round(scale * 1000) / 1000);
  for (const [step, px] of Object.entries(TEXT_SCALE))
    vars[`--text-${step}`] = half(Math.max(MIN_TEXT, px * scale));
  SPACE_SCALE.forEach((px, index) => {
    vars[`--space-${index}`] = half(px * scale);
  });
  for (const [name, px] of Object.entries(METRICS[values['appearance.density']]))
    vars[`--${name}`] = `${Math.round(px * scale)}px`;
  const family = values['appearance.uiFontFamily'].trim();
  vars['--font-ui'] = family ? `${family}, ${SYSTEM_UI_FONT}` : SYSTEM_UI_FONT;
  vars['--inactive-pane-dim'] = String(values['appearance.inactivePaneDimming']);
  return vars;
}

export function appearanceAttributes(values: Settings): Record<string, string> {
  return {
    density: values['appearance.density'],
    scrollbars: values['appearance.scrollbars'],
    paneHeader: values['appearance.paneHeader'],
    vibrancy: values['appearance.vibrancy'] ? 'on' : 'off',
    dimPanes: values['appearance.inactivePaneDimming'] > 0 ? 'on' : 'off',
  };
}
