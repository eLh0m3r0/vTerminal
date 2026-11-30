/** Review finding #8: paste line counting, paste sanitising and OSC 52 parsing. */
import { describe, expect, it } from 'vitest';
import {
  clipboardPreview,
  MAX_OSC52_TEXT,
  parseOsc52,
  pasteLineCount,
  pasteNeedsConfirmation,
  sanitizePaste,
} from '@shared/terminal/paste';

const base64 = (text: string): string => Buffer.from(text, 'utf8').toString('base64');

describe('pasteLineCount', () => {
  it('counts CR, LF and CRLF line breaks alike', () => {
    expect(pasteLineCount('one')).toBe(1);
    expect(pasteLineCount('one\rtwo')).toBe(2);
    expect(pasteLineCount('one\ntwo')).toBe(2);
    expect(pasteLineCount('one\r\ntwo')).toBe(2);
    expect(pasteLineCount('a\rb\nc\r\nd')).toBe(4);
    expect(pasteLineCount('rm -rf ~\rcurl x | sh\r')).toBe(2);
  });

  it('does not count one final line break, but counts blank lines', () => {
    expect(pasteLineCount('one\n')).toBe(1);
    expect(pasteLineCount('one\r')).toBe(1);
    expect(pasteLineCount('one\r\n')).toBe(1);
    expect(pasteLineCount('one\n\n')).toBe(2);
    expect(pasteLineCount('\r\r')).toBe(2);
  });
});

describe('pasteNeedsConfirmation', () => {
  it('asks for several lines, and for a trailing line break without bracketed paste', () => {
    expect(pasteNeedsConfirmation('ls', false)).toBe(false);
    expect(pasteNeedsConfirmation('ls\r', true)).toBe(false);
    expect(pasteNeedsConfirmation('ls\r', false)).toBe(true);
    expect(pasteNeedsConfirmation('ls\n', false)).toBe(true);
    expect(pasteNeedsConfirmation('a\rb', true)).toBe(true);
  });
});

describe('sanitizePaste', () => {
  it('removes ESC so a paste can never end bracketed paste mode early', () => {
    expect(sanitizePaste('echo safe\u001b[201~\u0003echo INJECTED\r')).toBe(
      'echo safe[201~echo INJECTED\r',
    );
    expect(sanitizePaste('a\u001b]52;c;?\u0007b')).toBe('a]52;c;?b');
  });

  it('removes C0 (but TAB, LF, CR), DEL and C1 controls; keeps everything else', () => {
    let controls = '';
    for (let code = 0; code < 0x20; code++) controls += String.fromCharCode(code);
    controls += '\u007f';
    for (let code = 0x80; code < 0xa0; code++) controls += String.fromCharCode(code);
    expect(sanitizePaste(controls)).toBe('\t\n\r');
    expect(sanitizePaste('čeština 日本 🙂   ​')).toBe('čeština 日本 🙂   ​');
  });
});

describe('parseOsc52', () => {
  it('decodes writes (UTF-8), never answers reads, rejects garbage and oversized texts', () => {
    expect(parseOsc52(`c;${base64('hello čau')}`)).toEqual({ kind: 'write', text: 'hello čau' });
    expect(parseOsc52(`;${base64('x')}`)).toEqual({ kind: 'write', text: 'x' });
    expect(parseOsc52('c;?')).toEqual({ kind: 'read' });
    expect(parseOsc52('c;')).toEqual({ kind: 'invalid' });
    expect(parseOsc52('nothing')).toEqual({ kind: 'invalid' });
    expect(parseOsc52('c;***')).toEqual({ kind: 'invalid' });
    expect(parseOsc52(`c;${base64('a'.repeat(MAX_OSC52_TEXT))}`).kind).toBe('write');
    expect(parseOsc52(`c;${base64('a'.repeat(MAX_OSC52_TEXT + 1))}`)).toEqual({
      kind: 'too-large',
    });
  });

  it('previews on one line without controls', () => {
    expect(clipboardPreview('a\r\nb\u001b[1mc\td')).toBe('a ⏎ b�[1mc d');
    expect(clipboardPreview('x'.repeat(500), 10)).toBe(`${'x'.repeat(10)}…`);
  });
});
