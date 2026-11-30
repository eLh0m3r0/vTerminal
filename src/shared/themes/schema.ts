/** Validation for themes that come from outside the code: custom themes in settings, imports. */
import * as v from '../schema';
import { isColor } from './color';
import { completeTheme } from './build';
import {
  OPTIONAL_UI_KEYS,
  SYNTAX_COLOR_KEYS,
  TERMINAL_COLOR_KEYS,
  UI_COLOR_KEYS,
  WORKSPACE_COLOR_KEYS,
} from './tokens';
import type { Theme } from './types';

const color = v.refine(v.string({ min: 4, max: 64 }), (text) =>
  isColor(text) ? null : `"${text}" is not a colour (use #rrggbb or rgba(r, g, b, a))`,
);

function colorGroup(
  keys: readonly string[],
  optional: readonly string[] = [],
): v.Schema<Record<string, string | undefined>> {
  return v.object(
    Object.fromEntries(
      keys.map((key) => [key, optional.includes(key) ? v.optional(color) : color]),
    ),
    { unknownKeys: 'strip' },
  );
}

export const THEME_ID = /^[a-z0-9][a-z0-9-]{0,99}$/;

/**
 * A complete theme. The groups are built from the runtime token lists, so TypeScript cannot see
 * their keys; the lists are checked against the Theme interfaces in ./tokens, which makes the cast
 * below sound. Optional UI tokens (`OPTIONAL_UI_KEYS`) a theme leaves out are derived.
 */
const rawThemeSchema = v.object(
  {
    id: v.string({ min: 1, max: 100, pattern: THEME_ID }),
    name: v.string({ min: 1, max: 100 }),
    kind: v.oneOf(['dark', 'light']),
    ui: colorGroup(UI_COLOR_KEYS, OPTIONAL_UI_KEYS),
    workspace: colorGroup(WORKSPACE_COLOR_KEYS),
    terminal: colorGroup(TERMINAL_COLOR_KEYS),
    syntax: colorGroup(SYNTAX_COLOR_KEYS),
  },
  { unknownKeys: 'strip' },
) as unknown as v.Schema<Parameters<typeof completeTheme>[0]>;

export const themeSchema: v.Schema<Theme> = {
  description: rawThemeSchema.description,
  check: (value, path, issues) => {
    const before = issues.length;
    const result = rawThemeSchema.check(value, path, issues);
    if (issues.length > before || typeof result !== 'object') return result as Theme;
    return completeTheme(result);
  },
};

/** Custom theme ids start with this prefix so they never collide with built-in ones. */
export const CUSTOM_THEME_PREFIX = 'custom-';
