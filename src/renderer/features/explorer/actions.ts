/**
 * The explorer's actions (`operations.ts`) load with the explorer, not with the app (startup
 * budget, SPEC §10). What is always loaded — commands, drag and drop, the runtime — reaches them
 * through `later`: the call runs as soon as the chunk is there (a failed load is reported and
 * tried again on the next call).
 */
import { retryingLoader } from '@shared/retry';
import { logWarning } from '../../workbench/report';
import type * as Operations from './operations';

const load = retryingLoader(
  () => import('./operations'),
  (error) => {
    logWarning('the explorer actions could not be loaded', error);
  },
);

/** A function of `operations.ts`, callable before its chunk is loaded. */
export function later<A extends unknown[]>(
  pick: (operations: typeof Operations) => (...args: A) => unknown,
): (...args: A) => void {
  return (...args) => {
    load()
      .then((operations) => pick(operations)(...args))
      .catch(() => undefined);
  };
}
