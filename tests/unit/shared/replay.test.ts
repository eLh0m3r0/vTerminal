import { Terminal } from '@xterm/headless';
import { afterEach, describe, expect, it } from 'vitest';
import { replayChunks, replayInto } from '@shared/terminal/replay';

const terminals: Terminal[] = [];
afterEach(() => {
  for (const term of terminals.splice(0)) term.dispose();
});

describe('replaying large snapshots', () => {
  it('splits into bounded pieces, never inside a surrogate pair', () => {
    const text = `ab😀cd${'x'.repeat(10)}😀`;
    const chunks = replayChunks(text, 3);
    expect(chunks.join('')).toBe(text);
    for (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(3);
      expect(chunk.length).toBeGreaterThan(0);
      const last = chunk.charCodeAt(chunk.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
    expect(replayChunks('')).toEqual([]);
  });

  it('writes 60 M characters; in one write xterm.js would drop what follows', async () => {
    const term = new Terminal({ cols: 120, rows: 30, scrollback: 100, allowProposedApi: true });
    terminals.push(term);
    const big = `${'z'.repeat(118)}\r\n`.repeat(500_000) + 'tail';
    expect(big.length).toBeGreaterThan(50_000_000);
    // In one piece, everything written after it is discarded ("write data discarded").
    const probe = new Terminal({ cols: 120, rows: 30, scrollback: 10, allowProposedApi: true });
    terminals.push(probe);
    probe.write(big);
    expect(() => {
      probe.write('banner');
    }).toThrow(/discarded/);
    expect(await replayInto(term, big)).toBe(true);
    const buffer = term.buffer.active;
    expect(buffer.getLine(buffer.baseY + buffer.cursorY)?.translateToString(true)).toBe('tail');
  }, 120_000);

  it('stops when the target goes away', async () => {
    const term = new Terminal({ cols: 80, rows: 10, allowProposedApi: true });
    terminals.push(term);
    let alive = 2;
    expect(await replayInto(term, 'x'.repeat(5 * 1024 * 1024), () => (alive -= 1) > 0)).toBe(false);
  });
});
