/**
 * The user's accent colour (Settings › Appearance) applied on top of any theme. Selection stays
 * neutral (docs/DESIGN.md): only focus, state and the primary action take the accent.
 */
import { alpha, ensureContrast, mix, readableOn } from './color';
import type { Theme } from './types';

export function withAccent(theme: Theme, accentColor: string): Theme {
  if (!accentColor) return theme;
  const dark = theme.kind === 'dark';
  const darkInk = mix(theme.ui.chrome, '#000000', 0.5);
  const accent = dark
    ? ensureContrast(accentColor, darkInk, 4.6)
    : ensureContrast(accentColor, '#ffffff', 4.6);
  return {
    ...theme,
    ui: {
      ...theme.ui,
      accent,
      accentText: dark ? readableOn(accent, darkInk, '#ffffff') : '#ffffff',
      accentSoft: alpha(accent, dark ? 0.15 : 0.11),
      focusRing: alpha(accent, dark ? 0.8 : 0.65),
      dropZone: alpha(accent, dark ? 0.16 : 0.1),
      dropZoneBorder: alpha(accent, dark ? 0.7 : 0.6),
    },
  };
}
