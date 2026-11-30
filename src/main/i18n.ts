// Main localises menus, dialogs and notifications in every language: load all dictionaries.
import '@shared/i18n/all';
import { app } from 'electron';
import {
  createTranslator,
  resolveLocale,
  type LanguageSetting,
  type Translator,
} from '@shared/i18n';

export function mainTranslator(language: LanguageSetting): Translator {
  return createTranslator(resolveLocale(language, app.getPreferredSystemLanguages()));
}
