/**
 * Every built-in palette beyond the default pair. Importing this module registers them (see
 * `builtInThemes()` in ./index). Main imports it at startup; the renderer loads it on demand.
 */
import { catppuccinLatte } from './catppuccinLatte';
import { catppuccinMocha } from './catppuccinMocha';
import { dracula } from './dracula';
import { githubDark } from './githubDark';
import { githubLight } from './githubLight';
import { gruvboxDark } from './gruvboxDark';
import { gruvboxLight } from './gruvboxLight';
import { builtInThemes, registerBuiltInThemes } from './index';
import { nord } from './nord';
import { oneDark } from './oneDark';
import { rosePine } from './rosePine';
import { rosePineDawn } from './rosePineDawn';
import { solarizedDark } from './solarizedDark';
import { solarizedLight } from './solarizedLight';
import { tokyoNight } from './tokyoNight';
import type { Theme } from './types';

registerBuiltInThemes([
  catppuccinMocha,
  catppuccinLatte,
  tokyoNight,
  dracula,
  nord,
  gruvboxDark,
  gruvboxLight,
  solarizedDark,
  solarizedLight,
  oneDark,
  rosePine,
  rosePineDawn,
  githubDark,
  githubLight,
]);

/** All built-in themes, in display order. */
export const builtInThemeCatalog: readonly Theme[] = builtInThemes();
