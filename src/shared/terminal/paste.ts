/**
 * What may go into a terminal as pasted text (⌘V, Edit › Paste, dropped paths, "insert path")
 * and what a program may put on the clipboard (OSC 52). Pure; used by the renderer.
 *
 * A paste is typed input: control characters in it are keystrokes. ESC could end bracketed
 * paste mode (`ESC [201~`) and run the rest as commands, ^C/^D/^Z act on the foreground job,
 * C1 controls (U+0080–U+009F) are 8-bit escape sequences for some programs. So everything but
 * TAB, LF and CR is removed; line breaks stay and are what the multi-line confirmation counts.
 */

// eslint-disable-next-line no-control-regex -- control characters are exactly what is removed
const UNSAFE_CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

export function sanitizePaste(text: string): string {
  return text.replace(UNSAFE_CONTROLS, '');
}

/** Lines of pasted text: CR, LF and CRLF each end a line; one final line break does not count. */
export function pasteLineCount(text: string): number {
  const normalized = text.replace(/\r\n?/g, '\n');
  const trimmed = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized;
  return trimmed.split('\n').length;
}

export function endsWithLineBreak(text: string): boolean {
  return text.endsWith('\n') || text.endsWith('\r');
}

/**
 * Whether a paste must be confirmed first: several lines (each may run), or a single line ending
 * in a line break while the program has not asked for bracketed paste (it would run at once).
 */
export function pasteNeedsConfirmation(text: string, bracketedPasteMode: boolean): boolean {
  return pasteLineCount(text) > 1 || (endsWithLineBreak(text) && !bracketedPasteMode);
}

/** Largest text a program may put on the clipboard with OSC 52 (UTF-16 units after decoding). */
export const MAX_OSC52_TEXT = 1024 * 1024;

export type Osc52Request =
  | { readonly kind: 'write'; readonly text: string }
  /** "?" — reading the clipboard is never allowed. */
  | { readonly kind: 'read' }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'too-large' };

/** Parses an OSC 52 payload `<selection>;<base64 | ?>`. */
export function parseOsc52(data: string): Osc52Request {
  const separator = data.indexOf(';');
  if (separator < 0) return { kind: 'invalid' };
  const payload = data.slice(separator + 1);
  if (payload === '?') return { kind: 'read' };
  if (payload === '') return { kind: 'invalid' };
  // Base64 grows 4:3; decoded UTF-8 is never shorter in UTF-16 units than in bytes.
  if (payload.length > Math.ceil((MAX_OSC52_TEXT * 4) / 3) + 4) return { kind: 'too-large' };
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
  } catch {
    return { kind: 'invalid' };
  }
  const text = new TextDecoder().decode(bytes);
  if (text.length > MAX_OSC52_TEXT) return { kind: 'too-large' };
  return { kind: 'write', text };
}

/** A short, single-line, control-free preview for the confirmation sheet. */
export function clipboardPreview(text: string, max = 160): string {
  const flat = text
    .replace(/\r\n?|\n/g, ' ⏎ ')
    .replace(UNSAFE_CONTROLS, '�')
    .replace(/\t/g, ' ');
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}
