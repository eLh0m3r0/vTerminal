import type { ITheme } from '@xterm/xterm';
import { themeCssVariables, type Theme } from '@shared/themes';
import { useSettings } from '../store/settings';

function apply(theme: Theme): void {
  const root = document.documentElement;
  for (const [name, value] of Object.entries(themeCssVariables(theme)))
    root.style.setProperty(name, value);
  root.dataset.theme = theme.kind;
  root.style.colorScheme = theme.kind;
}

/** Keeps the CSS variables in sync with the active theme. */
export function installThemeSync(): void {
  apply(useSettings.getState().theme);
  useSettings.subscribe((state, previous) => {
    if (state.theme !== previous.theme) apply(state.theme);
  });
}

export function xtermTheme(theme: Theme): ITheme {
  const {
    findMatchBackground: _match,
    findActiveMatchBackground: _active,
    ...colors
  } = theme.terminal;
  return {
    ...colors,
    scrollbarSliderBackground: theme.ui.scrollbar,
    scrollbarSliderHoverBackground: theme.ui.scrollbarHover,
    scrollbarSliderActiveBackground: theme.ui.scrollbarHover,
  };
}
