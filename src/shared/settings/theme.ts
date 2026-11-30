/** The theme the settings select: built-in and custom themes, follow-system, accent override. */
import { builtInThemes, resolveTheme, type Theme } from '../themes';
import { withAccent } from '../themes/accent';
import type { Settings } from './index';

export function availableThemes(values: Settings): readonly Theme[] {
  return [...builtInThemes(), ...values['appearance.customThemes']];
}

export function themeForSettings(values: Settings, systemPrefersDark: boolean): Theme {
  const theme = resolveTheme(
    {
      colorScheme: values['appearance.colorScheme'],
      darkTheme: values['appearance.darkTheme'],
      lightTheme: values['appearance.lightTheme'],
    },
    systemPrefersDark,
    availableThemes(values),
  );
  return withAccent(theme, values['appearance.accentColor']);
}
