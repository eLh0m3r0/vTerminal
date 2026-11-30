/**
 * Review 5, Q11: the cell widths docs/ARCHITECTURE.md §5 ("Character widths") documents. If
 * xterm.js gains grapheme clustering these change: revisit the note (and vim's behaviour).
 */
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { Terminal } from '@xterm/headless';
import { describe, expect, it } from 'vitest';

async function cells(text: string): Promise<number> {
  const term = new Terminal({ allowProposedApi: true, cols: 80, rows: 2 });
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  await new Promise<void>((resolve) => {
    term.write(text, resolve);
  });
  const column = term.buffer.active.cursorX;
  term.dispose();
  return column;
}

describe('terminal cell widths (Unicode 11, no grapheme clustering)', () => {
  it('draws a ZWJ sequence as its members and a flag as two letters', async () => {
    expect(await cells('\u{1F469}‍\u{1F4BB}')).toBe(4); // 👩‍💻: 👩 + 💻, ZWJ zero width
    expect(await cells('\u{1F1E8}\u{1F1FF}')).toBe(2); // 🇨🇿: two 1-cell regional indicators
    expect(await cells('\u{1F642}')).toBe(2); // a plain emoji stays wide
    expect(await cells('é')).toBe(1); // combining marks still join their base
  });
});
