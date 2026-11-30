/**
 * Reading large snapshot files without blocking the daemon: a snapshot holds up to 64 MiB of
 * terminal content (128 MiB as a legacy JSON document, where every escape sequence is escaped
 * again). One `toString` or `JSON.parse` of that stalls every other session for a long moment;
 * these decode piece by piece and let other work run in between.
 */
import { StringDecoder } from 'node:string_decoder';

/** Bytes decoded between two looks at the clock. */
const PIECE_BYTES = 1024 * 1024;
/** Longest stretch of decoding before other work gets a turn. */
const SLICE_MS = 8;

export type YieldNow = () => Promise<void>;

const immediate: YieldNow = () => new Promise((resolve) => setImmediate(resolve));

/** UTF-8 → string, in pieces (a multi-byte character split between pieces is kept whole). */
export async function decodeUtf8(
  bytes: Buffer,
  yieldNow: YieldNow = immediate,
  pieceBytes = PIECE_BYTES,
): Promise<string> {
  const decoder = new StringDecoder('utf8');
  const pieces: string[] = [];
  let sliceStart = performance.now();
  for (let offset = 0; offset < bytes.byteLength; offset += pieceBytes) {
    pieces.push(decoder.write(bytes.subarray(offset, offset + pieceBytes)));
    if (performance.now() - sliceStart >= SLICE_MS) {
      await yieldNow();
      sliceStart = performance.now();
    }
  }
  pieces.push(decoder.end());
  return pieces.join('');
}

const QUOTE = 0x22;
const BACKSLASH = 0x5c;
const SERIALIZED_KEY = Buffer.from('"serialized":"');

/**
 * A legacy (format 1) snapshot — one JSON document whose `serialized` string holds the terminal
 * — parsed without one huge `JSON.parse`: the metadata as a small document, the string decoded
 * piece by piece (each piece a JSON string of its own, cut where no escape and no UTF-8
 * character is split; a surrogate pair split between pieces joins up again). Returns the parsed
 * object (to be validated by the caller), or null when it is not such a document.
 */
export async function parseLegacySnapshot(
  content: Buffer,
  yieldNow: YieldNow = immediate,
  pieceBytes = PIECE_BYTES,
): Promise<unknown> {
  const key = content.indexOf(SERIALIZED_KEY);
  if (key < 0) return null;
  const start = key + SERIALIZED_KEY.byteLength;
  const pieces: string[] = [];
  let pieceStart = start;
  let sliceStart = performance.now();
  let end = -1;
  let i = start;
  while (i < content.byteLength) {
    const byte = content[i] as number;
    if (byte === QUOTE) {
      end = i;
      break;
    }
    if (byte === BACKSLASH) {
      // An escape: \uXXXX takes 6 bytes, the others 2.
      i += content[i + 1] === 0x75 ? 6 : 2;
      continue;
    }
    // A cut is safe before an ASCII byte or the lead byte of a UTF-8 character.
    if (i - pieceStart >= pieceBytes && (byte & 0xc0) !== 0x80) {
      pieces.push(JSON.parse(`"${content.toString('utf8', pieceStart, i)}"`) as string);
      pieceStart = i;
      if (performance.now() - sliceStart >= SLICE_MS) {
        await yieldNow();
        sliceStart = performance.now();
      }
    }
    i += 1;
  }
  if (end < 0) return null;
  pieces.push(JSON.parse(`"${content.toString('utf8', pieceStart, end)}"`) as string);
  // The rest of the document, with an empty string in place of the terminal.
  const metadata: unknown = JSON.parse(
    content.toString('utf8', 0, start) + content.toString('utf8', end),
  );
  if (typeof metadata !== 'object' || metadata === null) return null;
  return { ...metadata, serialized: pieces.join('') };
}
