/** Command palette state (always loaded; the palette itself is a lazy chunk). */
import { create } from 'zustand';
import { expectTypeahead } from '../../workbench/typeahead';
import type { ContextKey } from '@shared/commands';
import { currentContext } from '../../commands/registry';
import { endThemePreview } from '../../theme/preview';

export type PaletteMode = 'commands' | 'themes' | 'languages';

interface PaletteState {
  readonly mode: PaletteMode | null;
  /** Context when the palette opened (its own input must not count as "text input focus"). */
  readonly context: Readonly<Record<ContextKey, boolean>> | null;
  readonly returnFocus: HTMLElement | null;
}

export const usePalette = create<PaletteState>(() => ({
  mode: null,
  context: null,
  returnFocus: null,
}));

export function openPalette(mode: PaletteMode): void {
  const current = usePalette.getState();
  if (current.mode !== null) {
    usePalette.setState({ mode });
    return;
  }
  expectTypeahead();
  usePalette.setState({
    mode,
    context: currentContext(),
    returnFocus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
  });
}

export function closePalette(): Promise<void> {
  const { returnFocus } = usePalette.getState();
  endThemePreview();
  usePalette.setState({ mode: null, context: null, returnFocus: null });
  returnFocus?.focus();
  // Let the focus settle before a command evaluates its context.
  return new Promise((resolve) => requestAnimationFrame(() => resolve()));
}
