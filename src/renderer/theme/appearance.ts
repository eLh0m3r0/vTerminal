/**
 * Applies the non-colour appearance settings (Settings › Appearance) to the document: UI font and
 * text scale, density metrics, scroll bars, pane headers, inactive-pane dimming and vibrancy. They
 * become CSS variables and `data-*` attributes on <html>; styles/appearance.css does the rest.
 */
import type { Settings } from '@shared/settings';
import type { Theme } from '@shared/themes';
import { useSettings } from '../store/settings';
import { appearanceAttributes, appearanceVariables } from './appearance-values';
import '../styles/appearance.css';

function apply(values: Settings, theme: Theme): void {
  const root = document.documentElement;
  // Opaque chrome colour, the base of the translucent one used with vibrancy.
  root.style.setProperty('--chrome-opaque', theme.ui.chrome);
  root.style.setProperty('--sidebar-opaque', theme.ui.sidebar);
  for (const [name, value] of Object.entries(appearanceVariables(values)))
    root.style.setProperty(name, value);
  for (const [name, value] of Object.entries(appearanceAttributes(values)))
    root.dataset[name] = value;
}

export function installAppearanceSync(): void {
  const { values, theme } = useSettings.getState();
  apply(values, theme);
  useSettings.subscribe((state, previous) => {
    if (state.values !== previous.values || state.theme !== previous.theme)
      apply(state.values, state.theme);
  });
}
