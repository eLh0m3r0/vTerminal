import { describe, expect, it } from 'vitest';
import { rowsThatFit } from '../../../src/daemon/server';
import { byteLength, MAX_SNAPSHOT_BYTES } from '../../../src/daemon/snapshots';

describe('a too-large snapshot is retried with the rows that fit', () => {
  it('by its real UTF-8 size: plain ASCII keeps nearly all of what fits', async () => {
    // 20 000 rows of 1.5 KB each (ASCII: one byte per character): 30 MB per 20 000 rows. With
    // 45 000 rows the snapshot is ~67 MB, just over the limit.
    const row = `${'x'.repeat(1499)}\n`;
    const parts = Array.from({ length: 45_000 }, () => row);
    const bytes = await byteLength(parts);
    expect(bytes).toBeGreaterThan(MAX_SNAPSHOT_BYTES);
    const fit = rowsThatFit(45_000, bytes, MAX_SNAPSHOT_BYTES);
    // The rows that really fit: ~44 700. Guessing 3 bytes per character kept a third of that.
    expect(fit * 1500).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
    expect(fit).toBeGreaterThan(0.9 * (MAX_SNAPSHOT_BYTES / 1500));
  });

  it('multi-byte content fits fewer rows, never more than the limit', async () => {
    const row = `${'ž🙂'.repeat(400)}\n`;
    const parts = Array.from({ length: 12_000 }, () => row);
    const bytes = await byteLength(parts);
    const fit = rowsThatFit(12_000, bytes, MAX_SNAPSHOT_BYTES);
    expect(fit * Buffer.byteLength(row)).toBeLessThanOrEqual(MAX_SNAPSHOT_BYTES);
    expect(rowsThatFit(100, 0, MAX_SNAPSHOT_BYTES)).toBe(100);
  });
});
