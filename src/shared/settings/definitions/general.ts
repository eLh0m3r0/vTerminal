import * as v from '../../schema';
import { setting } from '../define';

export const generalSettings = {
  /** UI language; `system` follows the macOS preferred languages. */
  language: setting(v.oneOf(['system', 'en', 'cs']), 'system'),
  'statusBar.visible': setting(v.boolean(), true),
  /**
   * Opening a file next to a terminal splits the pane only if both halves keep this width (px);
   * otherwise the file stacks onto it ("Open to the Side" always splits).
   */
  'workbench.minSplitWidth': setting(v.number({ int: true, min: 280, max: 1200 }), 320),
  /**
   * Checks GitHub Releases at start and every few hours, downloads a newer version in the
   * background and installs it on the next quit (or "Restart to Update"). The only network
   * requests vTerminal makes itself; "Check for Updates…" works when this is off.
   */
  'updates.automatic': setting(v.boolean(), true),
};
