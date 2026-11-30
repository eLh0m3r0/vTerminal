/**
 * Incremental, bounded line reading of append-only JSONL logs. A file is read from where the
 * previous read stopped (only complete lines; a half-written last line is read next time), the
 * first read of a large file only covers its last `maxInitialBytes`, and lines are handed out
 * as Buffers so callers can test for a substring before decoding/parsing anything.
 */
import { open } from 'node:fs/promises';

export interface FileCursor {
  /** Byte offset after the last complete line handed out. */
  readonly offset: number;
  readonly ino: number;
  /** The first read skipped the beginning of the file. */
  readonly partial: boolean;
}

export interface TailOptions {
  /** How much of a file the first read covers at most (its end). */
  readonly maxInitialBytes: number;
  /** Longer lines are skipped (they are tool output, never a usage record). */
  readonly maxLineBytes: number;
  readonly chunkBytes?: number;
}

export interface TailResult {
  readonly cursor: FileCursor;
  readonly bytesRead: number;
  /** The file was replaced or truncated: drop what was parsed from it before. */
  readonly reset: boolean;
}

const NEWLINE = 0x0a;

const yieldToLoop = (): Promise<void> =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

export async function readNewLines(
  path: string,
  previous: FileCursor | null,
  options: TailOptions,
  onLine: (line: Buffer) => void,
): Promise<TailResult> {
  const handle = await open(path, 'r');
  try {
    const stat = await handle.stat();
    const size = stat.size;
    const continues = previous !== null && previous.ino === stat.ino && previous.offset <= size;
    let start: number;
    let partial: boolean;
    if (continues) {
      start = previous.offset;
      partial = previous.partial;
    } else {
      start = Math.max(0, size - options.maxInitialBytes);
      partial = start > 0;
    }
    // Starting mid-file: the first (cut) line is skipped.
    let skipping = !continues && start > 0;
    const chunkSize = options.chunkBytes ?? 1 << 20;
    const buffer = Buffer.allocUnsafe(chunkSize);
    let parts: Buffer[] = [];
    let pending = 0;
    let position = start;
    let offset = start;
    while (position < size) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(chunkSize, size - position),
        position,
      );
      if (bytesRead === 0) break;
      const chunk = buffer.subarray(0, bytesRead);
      let from = 0;
      for (;;) {
        const newline = chunk.indexOf(NEWLINE, from);
        if (newline === -1) break;
        const piece = chunk.subarray(from, newline);
        if (!skipping && pending + piece.length <= options.maxLineBytes) {
          const line = parts.length === 0 ? piece : Buffer.concat([...parts, piece]);
          if (line.length > 0) onLine(line);
        }
        skipping = false;
        parts = [];
        pending = 0;
        from = newline + 1;
        offset = position + from;
      }
      const rest = chunk.subarray(from);
      if (rest.length > 0 && !skipping) {
        pending += rest.length;
        if (pending > options.maxLineBytes) {
          // Too long to be a usage record: drop it and skip to its end.
          parts = [];
          pending = 0;
          skipping = true;
        } else {
          parts.push(Buffer.from(rest));
        }
      }
      position += bytesRead;
      await yieldToLoop();
    }
    return {
      cursor: { offset, ino: stat.ino, partial },
      bytesRead: position - start,
      reset: previous !== null && !continues,
    };
  } finally {
    await handle.close();
  }
}
