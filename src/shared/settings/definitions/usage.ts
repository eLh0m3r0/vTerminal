import * as v from '../../schema';
import { setting } from '../define';

/** Usage of Claude Code and Codex in the status bar, read from their local logs only. */
export const usageSettings = {
  'usage.enabled': setting(v.boolean(), true),
  'usage.claude': setting(v.boolean(), true),
  'usage.codex': setting(v.boolean(), true),
  /** What the status bar shows per tool. */
  'usage.claudeDisplay': setting(v.oneOf(['percent', 'tokens', 'hidden']), 'percent'),
  'usage.codexDisplay': setting(v.oneOf(['percent', 'tokens', 'hidden']), 'percent'),
};
