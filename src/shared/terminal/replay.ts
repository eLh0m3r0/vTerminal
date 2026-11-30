/**
 * Replaying a large serialised terminal (attach snapshot, reboot restore) into xterm.js.
 *
 * xterm.js discards written data once more than 50 MB wait for its parser ("write data
 * discarded"), and a snapshot of a long truecolour session is bigger than that. Writing it in
 * pieces and waiting for each piece to be parsed keeps the pending data, and so memory, bounded.
 */

/** Characters per piece: far below xterm's discard watermark, big enough to stay fast. */
export const REPLAY_CHUNK_CHARS = 1024 * 1024;

/** Splits `text` into pieces of at most `size` UTF-16 units, never inside a surrogate pair. */
export function replayChunks(text: string, size = REPLAY_CHUNK_CHARS): string[] {
  const chunks: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end -= 1;
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

/** What replayInto needs from a terminal (xterm.js and @xterm/headless both qualify). */
export interface ReplayTarget {
  write(data: string, callback?: () => void): void;
}

/**
 * Writes `text` piece by piece, each after the previous one was parsed. `alive` is asked before
 * every piece; when it returns false the replay stops (resolves false).
 */
export async function replayInto(
  target: ReplayTarget,
  text: string,
  alive: () => boolean = () => true,
): Promise<boolean> {
  for (const chunk of replayChunks(text)) {
    if (!alive()) return false;
    await new Promise<void>((resolve) => {
      target.write(chunk, resolve);
    });
  }
  return alive();
}
