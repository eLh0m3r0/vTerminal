import type { MessageTree } from '../../types';

/** Path access (main process): confirmations before something may run code. */
export default {
  launch: {
    message: 'Open “{name}”?',
    detail:
      'It is a program, a script or a launcher, so opening it lets it run with your permissions. Only continue if you trust it.',
    open: 'Open',
  },
} as const satisfies MessageTree;
