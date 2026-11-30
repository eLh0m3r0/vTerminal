import { describe, expect, it } from 'vitest';
import { ProgramColors } from '../../../src/daemon/programColors';

describe('program-set colours', () => {
  it('keeps what OSC 4/10/11/12 set, forgets what 104/110–112 reset, ignores queries', () => {
    const colors = new ProgramColors();
    colors.handle(4, '1;rgb:ff/00/00;2;#00ff00;3;?;300;red;4;\u001b[31m');
    colors.handle(10, 'white;black');
    colors.handle(12, '?');
    expect(colors.serialize()).toBe(
      '\u001b]4;1;rgb:ff/00/00\u001b\\\u001b]4;2;#00ff00\u001b\\' +
        '\u001b]10;white\u001b\\\u001b]11;black\u001b\\',
    );
    colors.handle(104, '1');
    colors.handle(111, '');
    expect(colors.serialize()).toBe('\u001b]4;2;#00ff00\u001b\\\u001b]10;white\u001b\\');
    colors.handle(104, '');
    colors.handle(110, '');
    expect(colors.serialize()).toBe('');
  });
});
