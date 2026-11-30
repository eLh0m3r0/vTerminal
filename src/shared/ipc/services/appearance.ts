import type { Theme } from '../../themes/types';
import * as v from '../../schema';
import { defineService, invoke } from '../define';

export type ThemeImportResult =
  | { readonly kind: 'imported'; readonly theme: Theme }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'failed'; readonly file: string; readonly message: string };

export interface ProcessMemory {
  /** app | renderer | gpu | utility | daemon | other */
  readonly kind: string;
  readonly pid: number;
  /** Physical footprint in bytes (as Activity Monitor's Memory column). */
  readonly bytes: number;
}

export const appearanceService = defineService(
  'appearance',
  {
    /** Families of the installed fixed-pitch fonts (macOS font manager), sorted. */
    monospaceFonts: invoke().returns<string[]>(),
    /** Asks for a Ghostty / iTerm2 / vTerminal theme file and converts it. */
    importTheme: invoke().returns<ThemeImportResult>(),
    /** Asks where to save the theme JSON. Returns false when cancelled. */
    exportTheme: invoke(v.string({ max: 2_000_000 }), v.string({ max: 200 })).returns<boolean>(),
    /** Live memory of every vTerminal process (Settings › Privacy). */
    processMemory: invoke().returns<ProcessMemory[]>(),
  },
  {},
);
