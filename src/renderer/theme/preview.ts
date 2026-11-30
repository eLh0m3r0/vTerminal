/**
 * Temporary theme preview (palette theme picker, settings theme gallery, theme editor): the whole
 * app — chrome and terminals — shows the theme until the preview ends, even while settings change
 * underneath. Ending restores the theme the settings select.
 *
 * A surface that previews passes an `owner` token and ends the preview with it, also when it
 * unmounts (e.g. Settings closed while the pointer still rests on a theme card): an owned end is
 * a no-op once another surface has taken the preview over.
 */
import type { Theme } from '@shared/themes';
import { setThemePreview, useSettings } from '../store/settings';

let currentOwner: object | null = null;

export function previewTheme(theme: Theme, owner?: object): void {
  currentOwner = owner ?? null;
  setThemePreview(theme);
}

/** Ends the preview; with `owner`, only when that owner started the current preview. */
export function endThemePreview(owner?: object): void {
  if (owner !== undefined && owner !== currentOwner) return;
  currentOwner = null;
  setThemePreview(null);
}

export function isPreviewingTheme(): boolean {
  return useSettings.getState().themePreview !== null;
}
