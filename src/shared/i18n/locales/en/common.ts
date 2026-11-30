import type { MessageTree } from '../../types';

export default {
  appName: 'vTerminal',
  ok: 'OK',
  cancel: 'Cancel',
  close: 'Close',
  rename: 'Rename',
  done: 'Done',
  dismiss: 'Dismiss',
  loading: 'Loading…',
  untitled: 'Untitled',
  moreActions: 'More Actions',
  more: 'More',
} as const satisfies MessageTree;
