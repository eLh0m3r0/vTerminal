/** English: the core dictionary plus the Settings texts (see ./core). */
import { enCore } from './core';
import settings from './settings';

export { enCore } from './core';

export const en = { ...enCore, settings } as const;

export type Messages = typeof en;
