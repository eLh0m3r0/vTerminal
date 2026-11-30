import { deferred } from '../../components/deferred';
import { useQuickOpen } from './state';

/** Quick open's chunk; preloaded when idle, see main.tsx. */
export const quickOpenChunk = deferred(() =>
  import('./QuickOpen').then((module) => module.default),
);

/** Mount point of quick open (⌘P). */
export function QuickOpenHost(): React.JSX.Element | null {
  const open = useQuickOpen((state) => state.open);
  const request = useQuickOpen((state) => state.request);
  return open ? <quickOpenChunk.Component key={request} /> : null;
}
