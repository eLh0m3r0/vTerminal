/**
 * Dictionaries and themes that are not part of the initial renderer chunk (SPEC §10): Czech
 * and the built-in palettes beyond the default pair load on demand. Both register themselves
 * with the shared registries when their module is evaluated.
 */
import { hasLocale, type Locale } from '@shared/i18n';
import { retryingLoader } from '@shared/retry';
import type { Settings } from '@shared/settings';
import { builtInCatalogLoaded, builtInThemes } from '@shared/themes';

// A failed load is not remembered: the next request loads again.
const loadThemes = retryingLoader(() => import('@shared/themes/catalog').then(() => undefined));
const loadCzech = retryingLoader(() => import('@shared/i18n/all').then(() => undefined));

export function ensureLocale(locale: Locale): Promise<void> {
  if (hasLocale(locale)) return Promise.resolve();
  return loadCzech();
}

/** Whether the theme selection names a built-in theme that is not loaded yet. */
export function needsThemeCatalog(values: Settings): boolean {
  if (builtInCatalogLoaded()) return false;
  const known = new Set([
    ...builtInThemes().map((theme) => theme.id),
    ...values['appearance.customThemes'].map((theme) => theme.id),
  ]);
  return !known.has(values['appearance.darkTheme']) || !known.has(values['appearance.lightTheme']);
}

export function ensureThemeCatalog(): Promise<void> {
  if (builtInCatalogLoaded()) return Promise.resolve();
  return loadThemes();
}
