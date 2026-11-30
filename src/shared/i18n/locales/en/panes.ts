import type { MessageTree } from '../../types';

export default {
  noRoomBeside: 'No room for another pane beside this one (each needs {width} px).',
  noRoomBelow: 'No room for another pane below this one.',
  splitAnyway: 'Split Anyway',
  morePanes: {
    left: 'Show hidden panes on the left',
    right: 'Show hidden panes on the right',
    up: 'Show hidden panes above',
    down: 'Show hidden panes below',
  },
  noRoomToSplit:
    'There was no room to open this beside the terminal (both panes need {width} px), so it opened in the same pane.',
  openToSideAnyway: 'Open to the Side',
  noFileWorkspace: 'Files open in a workspace with a folder on this machine. Open a folder first.',
  actions: 'Pane Actions',
  areaLabel: 'Panes',
  zoomed: 'Zoomed',
  unzoom: 'Restore layout',
  closeItem: 'Close {title}',
  divider: 'Resize panes',
  dropCenter: 'Move here',
  dropInsertPath: 'Insert path',
  dropOpenHere: 'Open here',
  dropLeft: 'Split left',
  dropRight: 'Split right',
  dropTop: 'Split up',
  dropBottom: 'Split down',
  itemLoading: 'Loading…',
  itemFailed: 'This item could not be loaded.',
  modified: 'Unsaved changes',
} as const satisfies MessageTree;
