/**
 * vtermd wire framing. Every frame is
 *
 *   u32 big-endian body length | body
 *
 * and the body starts with a one-byte kind:
 *
 *   KIND_JSON (1):     UTF-8 JSON control message (see ./messages.ts)
 *   KIND_DATA (2):     u8 session-id length | session id (ASCII) | raw terminal bytes
 *   KIND_SNAPSHOT (3): u32 big-endian request id | a piece of an attach snapshot (UTF-8 bytes)
 *
 * Data frames carry PTY output (daemon → client) and PTY input (client → daemon) without any
 * re-encoding. Attach snapshots travel as snapshot frames of at most MAX_DATA_CHUNK bytes ahead
 * of the attach response, so no reply ever comes near the frame limit. Bodies are capped at
 * MAX_FRAME_BYTES; anything malformed raises FrameError and the peer is disconnected (the daemon
 * itself never crashes on bad input).
 */

export const KIND_JSON = 1;
export const KIND_DATA = 2;
export const KIND_SNAPSHOT = 3;
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;
/** PTY output is forwarded in chunks of at most this size so that one frame never dominates. */
export const MAX_DATA_CHUNK = 256 * 1024;
const MAX_ID_BYTES = 64;
const ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export class FrameError extends Error {
  override name = 'FrameError';
}

export type Frame =
  | { readonly kind: typeof KIND_JSON; readonly message: unknown }
  | { readonly kind: typeof KIND_DATA; readonly sessionId: string; readonly data: Uint8Array }
  | { readonly kind: typeof KIND_SNAPSHOT; readonly rid: number; readonly data: Uint8Array };

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });

function header(bodyLength: number): Uint8Array {
  if (bodyLength > MAX_FRAME_BYTES) throw new FrameError(`frame too large: ${bodyLength} bytes`);
  const out = new Uint8Array(4 + bodyLength);
  new DataView(out.buffer).setUint32(0, bodyLength, false);
  return out;
}

export function encodeJsonFrame(message: unknown): Uint8Array {
  const json = encoder.encode(JSON.stringify(message));
  const out = header(1 + json.byteLength);
  out[4] = KIND_JSON;
  out.set(json, 5);
  return out;
}

export function encodeDataFrame(sessionId: string, data: Uint8Array): Uint8Array {
  if (!ID_PATTERN.test(sessionId) || sessionId.length > MAX_ID_BYTES) {
    throw new FrameError('invalid session id');
  }
  const id = encoder.encode(sessionId);
  const out = header(2 + id.byteLength + data.byteLength);
  out[4] = KIND_DATA;
  out[5] = id.byteLength;
  out.set(id, 6);
  out.set(data, 6 + id.byteLength);
  return out;
}

export function encodeSnapshotFrame(rid: number, data: Uint8Array): Uint8Array {
  if (!Number.isInteger(rid) || rid < 0 || rid > 0xffffffff) {
    throw new FrameError('invalid request id');
  }
  const out = header(5 + data.byteLength);
  out[4] = KIND_SNAPSHOT;
  new DataView(out.buffer).setUint32(5, rid, false);
  out.set(data, 9);
  return out;
}

function decodeBody(body: Uint8Array): Frame {
  if (body.byteLength === 0) throw new FrameError('empty frame');
  const kind = body[0];
  if (kind === KIND_JSON) {
    let text: string;
    try {
      text = decoder.decode(body.subarray(1));
    } catch {
      throw new FrameError('control frame is not valid UTF-8');
    }
    try {
      return { kind: KIND_JSON, message: JSON.parse(text) as unknown };
    } catch {
      throw new FrameError('control frame is not valid JSON');
    }
  }
  if (kind === KIND_DATA) {
    const idLength = body[1];
    if (
      idLength === undefined ||
      idLength === 0 ||
      idLength > MAX_ID_BYTES ||
      body.byteLength < 2 + idLength
    ) {
      throw new FrameError('data frame has an invalid session id length');
    }
    let sessionId: string;
    try {
      sessionId = decoder.decode(body.subarray(2, 2 + idLength));
    } catch {
      throw new FrameError('data frame session id is not valid UTF-8');
    }
    if (!ID_PATTERN.test(sessionId)) throw new FrameError('data frame has an invalid session id');
    return { kind: KIND_DATA, sessionId, data: body.slice(2 + idLength) };
  }
  if (kind === KIND_SNAPSHOT) {
    if (body.byteLength < 5) throw new FrameError('snapshot frame has no request id');
    const rid = new DataView(body.buffer, body.byteOffset + 1, 4).getUint32(0, false);
    return { kind: KIND_SNAPSHOT, rid, data: body.slice(5) };
  }
  throw new FrameError(`unknown frame kind ${String(kind)}`);
}

/**
 * Incremental decoder: feed arbitrary chunks, get complete frames. After a FrameError the decoder
 * is unusable (the stream is out of sync) and the connection must be closed.
 */
export class FrameDecoder {
  private chunks: Uint8Array[] = [];
  private buffered = 0;
  private failed = false;

  push(chunk: Uint8Array): Frame[] {
    if (this.failed) throw new FrameError('decoder already failed');
    this.chunks.push(chunk);
    this.buffered += chunk.byteLength;
    const frames: Frame[] = [];
    try {
      for (;;) {
        if (this.buffered < 4) break;
        const head = this.peek(4);
        const length = new DataView(head.buffer, head.byteOffset, 4).getUint32(0, false);
        if (length > MAX_FRAME_BYTES) throw new FrameError(`frame too large: ${length} bytes`);
        if (this.buffered < 4 + length) break;
        const all = this.take(4 + length);
        frames.push(decodeBody(all.subarray(4)));
      }
    } catch (error) {
      this.failed = true;
      this.chunks = [];
      this.buffered = 0;
      throw error;
    }
    return frames;
  }

  /** Bytes received but not yet forming a complete frame. */
  get pendingBytes(): number {
    return this.buffered;
  }

  private peek(n: number): Uint8Array {
    const first = this.chunks[0];
    if (first && first.byteLength >= n) return first.subarray(0, n);
    return this.concat(n, false);
  }

  private take(n: number): Uint8Array {
    return this.concat(n, true);
  }

  private concat(n: number, consume: boolean): Uint8Array {
    const out = new Uint8Array(n);
    let offset = 0;
    let index = 0;
    while (offset < n) {
      const chunk = this.chunks[index] as Uint8Array;
      const needed = n - offset;
      if (chunk.byteLength <= needed) {
        out.set(chunk, offset);
        offset += chunk.byteLength;
        index += 1;
      } else {
        out.set(chunk.subarray(0, needed), offset);
        offset += needed;
        if (consume) this.chunks[index] = chunk.subarray(needed);
      }
    }
    if (consume) {
      this.chunks.splice(0, index);
      this.buffered -= n;
    }
    return out;
  }
}
