import type { Translate } from '@shared/i18n';
import { useSettings } from '../store/settings';

/** Translation function for the current UI language; re-renders on language change. */
export function useT(): Translate {
  return useSettings((state) => state.translator.t);
}

/** For non-React code (controllers, command handlers). */
export const t: Translate = (key, params) => useSettings.getState().translator.t(key, params);
