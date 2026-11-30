import * as v from '../../schema';
import { defineService, invoke } from '../define';

export const confirmRequest = v.tagged('kind', {
  closeRunning: v.object({ kind: v.literal('closeRunning'), process: v.string({ max: 200 }) }),
  closeWorkspace: v.object({ kind: v.literal('closeWorkspace'), name: v.string({ max: 200 }) }),
  disconnectSsh: v.object({ kind: v.literal('disconnectSsh'), host: v.string({ max: 300 }) }),
  multilinePaste: v.object({
    kind: v.literal('multilinePaste'),
    lines: v.number({ int: true, min: 0 }),
  }),
  /** One line that ends in a line break, without bracketed paste: it would run at once. */
  pasteRuns: v.object({ kind: v.literal('pasteRuns') }),
  deleteTheme: v.object({ kind: v.literal('deleteTheme'), name: v.string({ max: 200 }) }),
  resetKeybindings: v.object({ kind: v.literal('resetKeybindings') }),
  /** Adding a workspace whose root covers far more than a project (state/broadRoots.ts). */
  broadRoot: v.object({
    kind: v.literal('broadRoot'),
    path: v.string({ max: 4096 }),
    reason: v.oneOf(['disk', 'home', 'aboveHome', 'topLevel']),
    host: v.optional(v.string({ max: 300 })),
  }),
});
export type ConfirmRequest = v.Infer<typeof confirmRequest>;

export const clipboardWriteRequest = v.object({
  /** Length of the text (UTF-16 units). */
  chars: v.number({ int: true, min: 0 }),
  /** Single-line, control-free start of the text. */
  preview: v.string({ max: 400 }),
});
export type ClipboardWriteRequest = v.Infer<typeof clipboardWriteRequest>;
/** once: this time; always: and set `terminal.clipboardWrite` to allow; deny. */
export type ClipboardWriteChoice = 'once' | 'always' | 'deny';

/** Native, localised confirmation sheets. */
export const dialogsService = defineService(
  'dialogs',
  {
    confirm: invoke(confirmRequest).returns<boolean>(),
    /** A program in the focused terminal wants to set the clipboard (OSC 52, setting `ask`). */
    clipboardWrite: invoke(clipboardWriteRequest).returns<ClipboardWriteChoice>(),
  },
  {},
);
