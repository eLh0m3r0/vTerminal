/** Registers every dictionary (main process, tests). The renderer loads them on demand. */
import './settingsTexts';
import { registerLocale } from './index';
import { cs } from './locales/cs';

registerLocale('cs', cs);
