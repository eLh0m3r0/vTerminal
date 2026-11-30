import type { MessageTree } from '../../types';

/** Window chrome: status bar, right sidebar, toasts. */
export default {
  statusBar: {
    label: 'Status bar',
    session: {
      running: '{process} is running',
      exited: '{process} has exited',
      runningShort: 'running',
      exitedShort: 'exited',
    },
    copyPath: 'Copy Path',
    revealInFinder: 'Reveal in Finder',
    copyBranch: 'Copy Branch Name',
    size: '{cols}×{rows}',
  },
  rightSidebar: {
    label: 'Right sidebar',
    title: 'Explorer',
    hide: 'Hide sidebar',
  },
  resizeSidebar: 'Resize sidebar',
  toasts: { label: 'Notifications', count: '×{count}' },
} as const satisfies MessageTree;
