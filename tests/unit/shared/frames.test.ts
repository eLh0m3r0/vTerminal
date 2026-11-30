import { describe, expect, it } from 'vitest';
import {
  FrameDecoder,
  FrameError,
  KIND_DATA,
  KIND_JSON,
  KIND_SNAPSHOT,
  MAX_DATA_CHUNK,
  MAX_FRAME_BYTES,
  encodeDataFrame,
  encodeJsonFrame,
  encodeSnapshotFrame,
  type Frame,
} from '@shared/protocol/frames';

const bytes = (...values: number[]): Uint8Array => new Uint8Array(values);

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** A raw frame with an arbitrary body (for malformed inputs). */
function rawFrame(body: Uint8Array, declaredLength = body.byteLength): Uint8Array {
  const out = new Uint8Array(4 + body.byteLength);
  new DataView(out.buffer).setUint32(0, declaredLength, false);
  out.set(body, 4);
  return out;
}

describe('encoding', () => {
  it('JSON frames carry a length prefix and kind byte', () => {
    const frame = encodeJsonFrame({ t: 'hello' });
    const body = new TextEncoder().encode('{"t":"hello"}');
    expect(new DataView(frame.buffer).getUint32(0, false)).toBe(1 + body.byteLength);
    expect(frame[4]).toBe(KIND_JSON);
    expect(frame.subarray(5)).toEqual(body);
  });

  it('data frames embed the session id', () => {
    const frame = encodeDataFrame('abc', bytes(1, 2, 3));
    expect(frame[4]).toBe(KIND_DATA);
    expect(frame[5]).toBe(3);
    expect(new TextDecoder().decode(frame.subarray(6, 9))).toBe('abc');
    expect([...frame.subarray(9)]).toEqual([1, 2, 3]);
  });

  it('rejects invalid ids and oversize frames', () => {
    expect(() => encodeDataFrame('a b', bytes())).toThrow(FrameError);
    expect(() => encodeDataFrame('', bytes())).toThrow(FrameError);
    expect(() => encodeDataFrame('x'.repeat(65), bytes())).toThrow(FrameError);
    expect(() => encodeDataFrame('a', new Uint8Array(MAX_FRAME_BYTES))).toThrow(/too large/);
    expect(() => encodeJsonFrame('x'.repeat(MAX_FRAME_BYTES))).toThrow(FrameError);
  });

  it('chunks fit into a frame', () => {
    expect(MAX_DATA_CHUNK + 2 + 64).toBeLessThanOrEqual(MAX_FRAME_BYTES);
    expect(() => encodeDataFrame('x'.repeat(64), new Uint8Array(MAX_DATA_CHUNK))).not.toThrow();
  });
});

describe('FrameDecoder', () => {
  const frames = [
    encodeJsonFrame({ t: 'req', rid: 1, op: 'list', args: {}, text: 'žluťoučký 🐎' }),
    encodeDataFrame('s1', new TextEncoder().encode('héllo\x1b[0m')),
    encodeDataFrame('s-2_x', new Uint8Array(0)),
    encodeJsonFrame([1, 2, 3]),
  ];
  const stream = concat(frames);

  function expectDecoded(decoded: readonly Frame[]): void {
    expect(decoded).toHaveLength(4);
    expect(decoded[0]).toEqual({
      kind: KIND_JSON,
      message: { t: 'req', rid: 1, op: 'list', args: {}, text: 'žluťoučký 🐎' },
    });
    expect(decoded[1]).toEqual({
      kind: KIND_DATA,
      sessionId: 's1',
      data: new TextEncoder().encode('héllo\x1b[0m'),
    });
    expect(decoded[2]).toEqual({ kind: KIND_DATA, sessionId: 's-2_x', data: new Uint8Array(0) });
    expect(decoded[3]).toEqual({ kind: KIND_JSON, message: [1, 2, 3] });
  }

  it('decodes a whole stream at once', () => {
    expectDecoded(new FrameDecoder().push(stream));
  });

  it('decodes when the stream is split at every possible byte', () => {
    for (let split = 0; split <= stream.byteLength; split += 1) {
      const decoder = new FrameDecoder();
      const decoded = [
        ...decoder.push(stream.subarray(0, split)),
        ...decoder.push(stream.subarray(split)),
      ];
      expectDecoded(decoded);
      expect(decoder.pendingBytes).toBe(0);
    }
  });

  it('decodes byte by byte', () => {
    const decoder = new FrameDecoder();
    const decoded: Frame[] = [];
    for (const byte of stream) decoded.push(...decoder.push(bytes(byte)));
    expectDecoded(decoded);
  });

  it('keeps an incomplete frame pending', () => {
    const decoder = new FrameDecoder();
    expect(decoder.push(stream.subarray(0, 3))).toEqual([]);
    expect(decoder.pendingBytes).toBe(3);
  });

  it('data payloads do not alias the input buffer', () => {
    const input = encodeDataFrame('s', bytes(7));
    const [frame] = new FrameDecoder().push(input);
    input.fill(0);
    expect(frame).toMatchObject({ data: bytes(7) });
  });

  const malformed: Record<string, Uint8Array> = {
    'oversize length': rawFrame(bytes(KIND_JSON), MAX_FRAME_BYTES + 1),
    'empty body': rawFrame(bytes()),
    'unknown kind': rawFrame(bytes(9, 1, 2)),
    'invalid JSON': rawFrame(concat([bytes(KIND_JSON), new TextEncoder().encode('{nope')])),
    'invalid UTF-8 JSON': rawFrame(bytes(KIND_JSON, 0xff, 0xfe)),
    'zero id length': rawFrame(bytes(KIND_DATA, 0, 1)),
    'id longer than body': rawFrame(bytes(KIND_DATA, 10, 0x61)),
    'id over 64 bytes': rawFrame(concat([bytes(KIND_DATA, 65), new Uint8Array(65).fill(0x61)])),
    'id with bad characters': rawFrame(
      concat([bytes(KIND_DATA, 3), new TextEncoder().encode('a/b')]),
    ),
    'id with invalid UTF-8': rawFrame(bytes(KIND_DATA, 2, 0xc3, 0x28)),
  };

  for (const [name, frame] of Object.entries(malformed)) {
    it(`rejects ${name}`, () => {
      expect(() => new FrameDecoder().push(frame)).toThrow(FrameError);
    });
  }

  it('is unusable after a failure', () => {
    const decoder = new FrameDecoder();
    expect(() => decoder.push(malformed['unknown kind'] as Uint8Array)).toThrow(FrameError);
    expect(decoder.pendingBytes).toBe(0);
    expect(() => decoder.push(encodeJsonFrame({}))).toThrow(/already failed/);
  });

  it('reports the oversize length before the body arrives', () => {
    const header = rawFrame(bytes(), MAX_FRAME_BYTES + 1).subarray(0, 4);
    expect(() => new FrameDecoder().push(header)).toThrow(/too large/);
  });

  it('accepts a frame of exactly the maximum size', () => {
    const frame = encodeDataFrame('a', new Uint8Array(MAX_FRAME_BYTES - 3));
    const [decoded] = new FrameDecoder().push(frame);
    expect(decoded?.kind).toBe(KIND_DATA);
  });
});

describe('snapshot frames', () => {
  it('carry a request id and raw bytes, split anywhere in the stream', () => {
    const data = new TextEncoder().encode('\x1b[31mé😀');
    const frame = encodeSnapshotFrame(0xfffffffe, data);
    const decoder = new FrameDecoder();
    const frames = [...frame].flatMap((byte) => decoder.push(bytes(byte)));
    expect(frames).toEqual([{ kind: KIND_SNAPSHOT, rid: 0xfffffffe, data }]);
  });

  it('reject invalid request ids and bodies without one', () => {
    expect(() => encodeSnapshotFrame(-1, bytes())).toThrow(FrameError);
    expect(() => encodeSnapshotFrame(2 ** 32, bytes())).toThrow(FrameError);
    const truncated = bytes(0, 0, 0, 3, KIND_SNAPSHOT, 0, 0);
    expect(() => new FrameDecoder().push(truncated)).toThrow(FrameError);
  });
});
