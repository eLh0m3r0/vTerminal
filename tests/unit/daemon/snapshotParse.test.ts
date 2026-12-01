import { describe, expect, it } from 'vitest';
import { decodeUtf8, parseLegacySnapshot } from '../../../src/daemon/snapshotParse';

const tricky = `plain \u001b[31mred\u001b[0m "quoted" back\\slash tab\t nl\r\n ěščř 🙂🧑‍💻 \u0000 end`;

describe('snapshot parsing in pieces', () => {
  it('decodes UTF-8 cut anywhere, multi-byte characters kept whole', async () => {
    const bytes = Buffer.from(tricky.repeat(20), 'utf8');
    for (const piece of [1, 2, 3, 7, 64]) {
      expect(await decodeUtf8(bytes, () => Promise.resolve(), piece)).toBe(tricky.repeat(20));
    }
  });

  it('parses a legacy document like JSON.parse, cut at any piece size', async () => {
    const document = {
      version: 1,
      id: 's1',
      savedAt: 5,
      cwd: '/tmp',
      file: '/bin/zsh',
      cols: 80,
      rows: 24,
      title: 'a "title"',
      serialized: tricky.repeat(50),
    };
    const content = Buffer.from(JSON.stringify(document), 'utf8');
    for (const piece of [1, 2, 5, 6, 7, 13, 1000]) {
      expect(await parseLegacySnapshot(content, () => Promise.resolve(), piece)).toEqual(document);
    }
    expect(await parseLegacySnapshot(Buffer.from('{"version":1}'))).toBeNull();
    expect(await parseLegacySnapshot(Buffer.from('{"serialized":"unterminated'))).toBeNull();
  });

  it('a 64 MiB legacy snapshot never blocks for long', async () => {
    const serialized = `${'\u001b[38;2;1;2;3mabc ěš 🙂'.repeat(64)}\r\n`.repeat(40_000);
    const content = Buffer.from(
      JSON.stringify({
        version: 1,
        id: 'big',
        savedAt: 1,
        cwd: null,
        file: '/bin/sh',
        cols: 80,
        rows: 24,
        title: '',
        serialized,
      }),
      'utf8',
    );
    expect(content.byteLength).toBeGreaterThan(64 * 1024 * 1024);
    let last = performance.now();
    let longest = 0;
    const parsed = (await parseLegacySnapshot(content, async () => {
      const now = performance.now();
      longest = Math.max(longest, now - last);
      await new Promise((resolve) => setImmediate(resolve));
      last = performance.now();
    })) as { serialized: string };
    expect(parsed.serialized === serialized).toBe(true);
    // One JSON.parse of the whole file blocks for several hundred milliseconds; every piece must
    // stay far below that. Measured on the same machine, so a slow CI runner scales both.
    const start = performance.now();
    JSON.parse(content.toString('utf8'));
    const whole = performance.now() - start;
    expect(longest).toBeLessThan(Math.max(100, whole / 2));
  }, 120_000);
});
