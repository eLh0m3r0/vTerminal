import { create } from 'zustand';
import { createTranslator, hasLocale, resolveLocale, type Translator } from '@shared/i18n';
import type { SettingsSnapshot } from '@shared/ipc/services/settings';
import { defaultSettings, type Settings } from '@shared/settings';
import { themeForSettings } from '@shared/settings/theme';
import type { Theme } from '@shared/themes';
import { ensureLocale, ensureThemeCatalog, needsThemeCatalog } from './lazyCatalogs';

interface SettingsState {
  readonly values: Settings;
  readonly invalidKeys: readonly string[];
  readonly systemDark: boolean;
  readonly systemLanguages: readonly string[];
  /** A theme shown temporarily instead of the selected one (pickers, theme editor). */
  readonly themePreview: Theme | null;
  /** Derived: active theme and translator, recomputed when their inputs change. */
  readonly theme: Theme;
  readonly translator: Translator;
}

function derive(
  values: Settings,
  systemDark: boolean,
  systemLanguages: readonly string[],
): Pick<SettingsState, 'theme' | 'translator'> {
  const locale = resolveLocale(values.language, systemLanguages);
  // A language or theme whose chunk is not loaded yet: load it, then derive again (the app
  // shows English / the default theme for that moment; boot awaits both before rendering).
  if (!hasLocale(locale) || needsThemeCatalog(values)) {
    void Promise.all([ensureLocale(locale), ensureThemeCatalog()]).then(rederive);
  }
  return {
    theme: useSettings.getState().themePreview ?? themeForSettings(values, systemDark),
    translator: createTranslator(locale),
  };
}

function rederive(): void {
  const { values, systemDark, systemLanguages } = useSettings.getState();
  useSettings.setState(derive(values, systemDark, systemLanguages));
}

/** Loads the language and theme chunks the given settings need (boot awaits this). */
export async function loadCatalogsFor(
  values: Settings,
  systemLanguages: readonly string[],
): Promise<void> {
  await Promise.all([
    ensureLocale(resolveLocale(values.language, systemLanguages)),
    needsThemeCatalog(values) ? ensureThemeCatalog() : Promise.resolve(),
  ]);
}

const initialValues = defaultSettings();

export const useSettings = create<SettingsState>(() => ({
  values: initialValues,
  invalidKeys: [],
  systemDark: false,
  systemLanguages: navigator.languages,
  themePreview: null,
  theme: themeForSettings(initialValues, false),
  translator: createTranslator(resolveLocale(initialValues.language, navigator.languages)),
}));

/** Shows `theme` everywhere until {@link setThemePreview}(null); null restores the selection. */
export function setThemePreview(theme: Theme | null): void {
  const { values, systemDark, themePreview } = useSettings.getState();
  if (themePreview === theme) return;
  useSettings.setState({
    themePreview: theme,
    theme: theme ?? themeForSettings(values, systemDark),
  });
}

export function applySettingsSnapshot(snapshot: SettingsSnapshot): void {
  const { systemDark, systemLanguages } = useSettings.getState();
  useSettings.setState({
    values: snapshot.values,
    invalidKeys: snapshot.invalidKeys,
    ...derive(snapshot.values, systemDark, systemLanguages),
  });
}

export function setSystemLanguages(languages: readonly string[]): void {
  const { values, systemDark } = useSettings.getState();
  useSettings.setState({ systemLanguages: languages, ...derive(values, systemDark, languages) });
}

/** The OS appearance as reported by main (nativeTheme), at startup and on every change. */
export function setSystemDark(dark: boolean): void {
  const { values, systemLanguages } = useSettings.getState();
  useSettings.setState({ systemDark: dark, ...derive(values, dark, systemLanguages) });
}
