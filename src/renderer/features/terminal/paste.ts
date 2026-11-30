/**
 * The one way text is pasted into a terminal (⌘V, Edit › Paste, the context menu) and the policy
 * for programs writing the clipboard (OSC 52). Text is sanitised (@shared/terminal/paste), and a
 * paste that would run something — several lines, or a line ending in a line break while the
 * program has no bracketed paste — is confirmed first (setting `terminal.confirmMultilinePaste`).
 */
import {
  clipboardPreview,
  pasteLineCount,
  pasteNeedsConfirmation,
  sanitizePaste,
} from '@shared/terminal/paste';
import { bridge, call } from '../../ipc';
import { useSettings } from '../../store/settings';
import { logWarning, reportError } from '../../workbench/report';
import { writeSetting } from '../settings/write';
import { userMessage } from '../../workbench/errors';

export interface PasteTarget {
  readonly bracketedPasteMode: boolean;
  paste(text: string): void;
  focus(): void;
}

export async function pasteIntoTerminal(target: PasteTarget, text: string): Promise<void> {
  const clean = sanitizePaste(text);
  if (clean === '') return;
  if (
    useSettings.getState().values['terminal.confirmMultilinePaste'] &&
    pasteNeedsConfirmation(clean, target.bracketedPasteMode)
  ) {
    const lines = pasteLineCount(clean);
    let confirmed: boolean;
    try {
      confirmed = await call(
        bridge.dialogs.confirm(
          lines > 1 ? { kind: 'multilinePaste', lines } : { kind: 'pasteRuns' },
        ),
      );
    } catch (error) {
      reportError(
        'notices.openFailed',
        { target: 'clipboard', message: userMessage(error) },
        error,
      );
      return;
    }
    if (!confirmed) {
      target.focus();
      return;
    }
  }
  target.paste(clean);
  target.focus();
}

export type ClipboardWriteOutcome = 'written' | 'denied' | 'ignored';

/** One sheet at a time: output cannot queue up sheets. */
let asking = false;

/**
 * A program asked to set the clipboard (the caller checked that its terminal is focused and
 * visible). Honours `terminal.clipboardWrite`.
 */
export async function requestClipboardWrite(text: string): Promise<ClipboardWriteOutcome> {
  const mode = useSettings.getState().values['terminal.clipboardWrite'];
  if (mode === 'deny') return 'denied';
  if (mode === 'allow') {
    bridge.system.writeClipboard(text);
    return 'written';
  }
  if (asking) return 'ignored';
  asking = true;
  try {
    const choice = await call(
      bridge.dialogs.clipboardWrite({ chars: text.length, preview: clipboardPreview(text) }),
    );
    if (choice === 'deny') return 'denied';
    if (choice === 'always') void writeSetting('terminal.clipboardWrite', 'allow');
    bridge.system.writeClipboard(text);
    return 'written';
  } catch (error) {
    logWarning('clipboard write request failed', error);
    return 'ignored';
  } finally {
    asking = false;
  }
}
