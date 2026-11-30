/**
 * Registers the English Settings texts. Imported by the Settings view (a lazy chunk), by
 * `./all` (main, tests) — never by the renderer's initial chunk.
 */
import { registerEnglishSettings } from './index';
import settings from './locales/en/settings';

registerEnglishSettings(settings);
