import { useSettings } from '../store/settings';

/** Keeps <html lang> in sync with the UI language (VoiceOver pronunciation). */
export function installLanguageSync(): void {
  document.documentElement.lang = useSettings.getState().translator.locale;
  useSettings.subscribe((state) => {
    document.documentElement.lang = state.translator.locale;
  });
}
