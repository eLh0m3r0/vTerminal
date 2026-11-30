import { deferred } from '../../components/deferred';
import { usePalette } from './state';

/** The command palette's chunk (themes, previews); preloaded when idle, see main.tsx. */
export const commandPaletteChunk = deferred(() =>
  import('./CommandPalette').then((module) => module.default),
);

/** Mount point of the command palette (⇧⌘P). */
export function CommandPaletteHost(): React.JSX.Element | null {
  const open = usePalette((state) => state.mode !== null);
  return open ? <commandPaletteChunk.Component /> : null;
}
