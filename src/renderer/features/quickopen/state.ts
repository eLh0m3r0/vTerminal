/** Quick open (⌘P) visibility; the palette itself is lazily loaded on first use. */
import { create } from 'zustand';
import { expectTypeahead } from '../../workbench/typeahead';

interface QuickOpenState {
  readonly open: boolean;
  /** Bumped on every open request (re-opening while open re-focuses and re-selects). */
  readonly request: number;
}

export const useQuickOpen = create<QuickOpenState>(() => ({ open: false, request: 0 }));

export function openQuickOpen(): void {
  // Its code may still be loading: keep what is typed meanwhile (QA Q2).
  if (!useQuickOpen.getState().open) expectTypeahead();
  useQuickOpen.setState((state) => ({ open: true, request: state.request + 1 }));
}

export function closeQuickOpen(): void {
  useQuickOpen.setState({ open: false });
}
