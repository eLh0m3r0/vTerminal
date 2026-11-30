import type { MessageTree } from '../../types';

/** Item types whose full implementation lands in a later milestone render a placeholder. */
export default {
  editor: { title: 'Editor' },
  preview: { title: 'Preview' },
  diff: { title: 'Diff' },
  search: { title: 'Search' },
  settings: { title: 'Settings' },
  placeholder: {
    heading: '{type} is not available yet',
    body: 'This item type is part of an upcoming version of vTerminal.',
  },
} as const satisfies MessageTree;
