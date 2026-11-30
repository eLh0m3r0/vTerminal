/**
 * Type-ahead for inputs whose code is still loading (QA Q2). Opening quick open (⌘P), the
 * command palette (⇧⌘P), workspace search (⇧⌘F) or the Add SSH dialog may have to fetch a
 * chunk first; whatever the user types meanwhile used to land in the terminal or nowhere. The
 * command that opens such an input calls `expectTypeahead()`; until the input claims the keys
 * (`claimTypeahead()`, when it takes the focus) printable keys, Backspace and Return are kept
 * here instead. Shortcuts (⌘/⌃) pass through; Escape gives up and passes through too.
 */

export interface Typeahead {
  readonly text: string;
  /** Return was pressed (⌘↵: `alternate`); the input acts on it once it has results. */
  readonly enter: { readonly alternate: boolean } | null;
}

/** Long enough for a slow chunk; an input that never appears releases the keyboard again. */
const MAX_WAIT_MS = 3000;

let pending: { text: string; enter: Typeahead['enter']; timer: number } | null = null;

function onKeyDown(event: KeyboardEvent): void {
  if (!pending || event.isComposing) return;
  if (event.key === 'Escape') {
    stop();
    return;
  }
  if (event.key === 'Enter') pending.enter = { alternate: event.metaKey || event.ctrlKey };
  else if (event.metaKey || event.ctrlKey || event.altKey) return;
  else if (event.key === 'Backspace') pending.text = pending.text.slice(0, -1);
  else if ([...event.key].length === 1) pending.text += event.key;
  else return;
  event.preventDefault();
  event.stopImmediatePropagation();
}

function stop(): void {
  if (!pending) return;
  window.clearTimeout(pending.timer);
  window.removeEventListener('keydown', onKeyDown, true);
  pending = null;
}

/** An input is on its way: keep what is typed until it claims it. */
export function expectTypeahead(): void {
  if (pending) {
    window.clearTimeout(pending.timer);
    pending.timer = window.setTimeout(stop, MAX_WAIT_MS);
    return;
  }
  pending = { text: '', enter: null, timer: window.setTimeout(stop, MAX_WAIT_MS) };
  window.addEventListener('keydown', onKeyDown, true);
}

/** The input is there and focused: what was typed before it (null when nothing). */
export function claimTypeahead(): Typeahead | null {
  if (!pending) return null;
  const { text, enter } = pending;
  stop();
  return text === '' && enter === null ? null : { text, enter };
}
