import * as v from '../../schema';
import { setting } from '../define';

export const explorerSettings = {
  /** Show entries whose name starts with a dot. */
  'explorer.showHidden': setting(v.boolean(), true),
  /** Names never shown in the explorer. */
  'explorer.exclude': setting(v.array(v.string({ min: 1, max: 255 }), { max: 200 }), [
    '.git',
    '.DS_Store',
  ]),
  /** Git-ignored entries: shown dimmed, or hidden. */
  'explorer.gitIgnored': setting(v.oneOf(['dim', 'hide']), 'dim'),
  'explorer.gitDecorations': setting(v.boolean(), true),
  /** By a date (modified, added to its folder): newest first, folders and files together. */
  'explorer.sort': setting(v.oneOf(['name', 'type', 'modified', 'added']), 'name'),
  /** Reveal and highlight the working directory of the active terminal. */
  'explorer.followTerminalCwd': setting(v.boolean(), true),
  /** Ask before moving items to the Trash (remote deletes always ask). */
  'explorer.confirmTrash': setting(v.boolean(), false),
};
