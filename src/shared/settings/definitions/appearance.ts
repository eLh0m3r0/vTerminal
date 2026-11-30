import * as v from '../../schema';
import { DEFAULT_THEME_IDS } from '../../themes';
import { themeSchema } from '../../themes/schema';
import { setting } from '../define';

const hexOrEmpty = v.string({ max: 7, pattern: /^(#[0-9a-fA-F]{6})?$/ });

export const appearanceSettings = {
  'appearance.colorScheme': setting(v.oneOf(['system', 'light', 'dark']), 'system'),
  'appearance.darkTheme': setting(v.string({ min: 1, max: 100 }), DEFAULT_THEME_IDS.dark),
  'appearance.lightTheme': setting(v.string({ min: 1, max: 100 }), DEFAULT_THEME_IDS.light),
  /** User themes (duplicated, edited or imported); edited in Settings › Appearance › Themes. */
  'appearance.customThemes': setting(v.array(themeSchema, { max: 100 }), []),
  /** Overrides the theme's accent colour; empty = the theme's own. */
  'appearance.accentColor': setting(hexOrEmpty, ''),
  /** UI font family (CSS font-family list); empty = the system font. */
  'appearance.uiFontFamily': setting(v.string({ max: 300 }), ''),
  /** Interface size: body text in px; text, spacing, rows, controls and icons scale with it. */
  'appearance.uiFontSize': setting(v.number({ int: true, min: 11, max: 20 }), 13),
  'appearance.density': setting(v.oneOf(['compact', 'comfortable']), 'comfortable'),
  /** Translucent window chrome (macOS vibrancy behind sidebars and bars). */
  'appearance.vibrancy': setting(v.boolean(), false),
  'appearance.windowOpacity': setting(v.number({ min: 0.6, max: 1 }), 1),
  'appearance.tabBarPosition': setting(v.oneOf(['top', 'bottom']), 'top'),
  /** `multiple`: only when the workspace has more than one tab. */
  'appearance.tabBarVisibility': setting(v.oneOf(['always', 'multiple', 'never']), 'always'),
  /** Side of the workspace sidebar; the explorer takes the other side. */
  'appearance.workspacesSide': setting(v.oneOf(['left', 'right']), 'left'),
  /** `auto`: no header for a pane that is alone in its tab with a single item. */
  'appearance.paneHeader': setting(v.oneOf(['standard', 'compact', 'auto']), 'auto'),
  /** How much panes other than the focused one are dimmed (0 = not at all). */
  'appearance.inactivePaneDimming': setting(v.number({ min: 0, max: 0.6 }), 0),
  'appearance.scrollbars': setting(v.oneOf(['thin', 'standard', 'hidden']), 'thin'),
  /** The action bar at the foot of the workspaces sidebar (Settings, palette, search, theme). */
  'appearance.actionBar': setting(v.boolean(), true),
  /** A compact git branch (and dirty mark) on each workspace row in the sidebar. */
  'appearance.workspaceBranch': setting(v.boolean(), false),
};
