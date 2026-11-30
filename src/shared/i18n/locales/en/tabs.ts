import type { MessageTree } from '../../types';

export default {
  barLabel: 'Tabs',
  newTab: 'New tab',
  close: 'Close tab',
  allTabs: 'All tabs ({count})',
  untitled: 'Terminal',
  unread: 'New output',
  bell: 'Bell',
  limitReached: 'A workspace can have at most {count} tabs. Close one to open another.',
  otherMachine:
    'This tab can’t move to “{name}”: that workspace is on another machine than the tab’s terminals and files.',
  renamePlaceholder: 'Tab name',
} as const satisfies MessageTree;
