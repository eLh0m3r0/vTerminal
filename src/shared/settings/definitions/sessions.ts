import * as v from '../../schema';
import { setting } from '../define';

export const sessionSettings = {
  /** What quitting the app does with running terminal sessions. */
  'sessions.onQuit': setting(v.oneOf(['keep', 'ask', 'end']), 'keep'),
  /** Ask before closing a tab/pane whose terminal runs something other than the shell. */
  'sessions.confirmCloseRunning': setting(v.boolean(), true),
};
