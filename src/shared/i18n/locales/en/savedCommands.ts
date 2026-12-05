import type { MessageTree } from '../../types';

/** Saved commands outside Settings: the new-tab menu and notices (SPEC §4.2). */
export default {
  /** The menu of the new-tab button (its chevron, or a secondary click on +). */
  menuLabel: 'Saved Commands',
  empty: 'No Saved Commands',
  folderMissing: 'The folder {path} of “{name}” does not exist, so the command did not run.',
} as const satisfies MessageTree;
