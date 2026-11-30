import { readdirSync, readlinkSync, realpathSync, renameSync, unlinkSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { tempPath, writeFileAtomicSync, writeTempFile } from './atomicFile';

export interface SerialWriteOptions {
  /**
   * Asked synchronously right before the commit; returning false discards this attempt and
   * produces the content again (e.g. the file was edited externally since `produce` read it).
   */
  readonly isCurrent?: () => boolean;
}

/** Attempts per write before an `isCurrent` that keeps failing is reported as an error. */
const MAX_ATTEMPTS = 5;

/**
 * The single writer of one file. Writes are atomic (temp file + fsync + rename) and serialised:
 * an async write starts only after the previous one finished, and its content is produced when
 * it starts, so it always reflects the latest state. Every write takes a monotonic generation when
 * it starts and commits — a synchronous rename, so nothing can run between the check and the
 * rename — only if no later write committed first. `writeSync` (the quit path) therefore always
 * wins over an async write that is still in flight, and removes that write's temp file, so a
 * quit right after it leaves nothing behind (temp files of a run that died are removed when the
 * next one starts).
 *
 * A symlinked file (dotfiles) stays a link: writes go to where it points.
 */
export class SerialFileWriter {
  private issued = 0;
  private committed = 0;
  private tail: Promise<unknown> = Promise.resolve();
  /** Temp file of the async write in progress. */
  private inFlight: string | null = null;

  constructor(
    readonly path: string,
    private readonly mode = 0o600,
  ) {
    removeStaleTemps(path);
    const target = resolveTarget(path);
    if (target !== path) removeStaleTemps(target);
  }

  /** The file writes go to: the path itself, or where a symlink at it points. */
  target(): string {
    return resolveTarget(this.path);
  }

  /**
   * Queues a write. `produce` returns the content, or null to skip writing. Resolves true when
   * this write was committed, false when it was skipped or superseded by a later write.
   */
  write(produce: () => string | null, options: SerialWriteOptions = {}): Promise<boolean> {
    const run = (): Promise<boolean> => this.run(produce, options);
    const result = this.tail.then(run, run);
    this.tail = result.catch(() => undefined);
    return result;
  }

  /** Writes now, synchronously; supersedes every write that has not committed yet. */
  writeSync(data: string): void {
    const generation = (this.issued += 1);
    if (this.inFlight !== null) discard(this.inFlight);
    writeFileAtomicSync(this.target(), data, this.mode);
    this.committed = Math.max(this.committed, generation);
  }

  private async run(produce: () => string | null, options: SerialWriteOptions): Promise<boolean> {
    for (let attempt = 1; ; attempt += 1) {
      const generation = (this.issued += 1);
      const data = produce();
      if (data === null) return false;
      const target = this.target();
      const temp = tempPath(target);
      this.inFlight = temp;
      try {
        await writeTempFile(temp, data, this.mode);
      } catch (error) {
        await rm(temp, { force: true });
        throw error;
      } finally {
        this.inFlight = null;
      }
      // From here on everything is synchronous: the check and the rename cannot be interleaved.
      if (this.committed > generation) {
        discard(temp);
        return false;
      }
      if (options.isCurrent && !options.isCurrent()) {
        discard(temp);
        if (attempt >= MAX_ATTEMPTS) {
          throw new Error(`${this.path} kept changing while it was being saved`);
        }
        continue;
      }
      try {
        renameSync(temp, target);
      } catch (error) {
        discard(temp);
        throw error;
      }
      this.committed = generation;
      return true;
    }
  }
}

/** Follows symlinks, also dangling ones (the file is then created where the link points). */
function resolveTarget(path: string): string {
  let current = path;
  for (let depth = 0; depth < 16; depth += 1) {
    try {
      return realpathSync(current);
    } catch {
      // Missing: a dangling link (follow it) or simply a file that does not exist yet.
    }
    let link: string;
    try {
      link = readlinkSync(current);
    } catch {
      return current;
    }
    current = resolve(dirname(current), link);
  }
  return current;
}

/** `.<name>.<pid>.<hex>.tmp` files of other (dead) processes next to `path`. */
function removeStaleTemps(path: string): void {
  const name = basename(path);
  let entries: string[];
  try {
    entries = readdirSync(dirname(path));
  } catch {
    return;
  }
  for (const entry of entries) {
    const match = /^\.(.+)\.(\d+)\.[0-9a-f]{8}\.tmp$/.exec(entry);
    if (match?.[1] === name && Number(match[2]) !== process.pid) {
      discard(resolve(dirname(path), entry));
    }
  }
}

function discard(temp: string): void {
  try {
    unlinkSync(temp);
  } catch {
    // Already gone; nothing else to clean up.
  }
}
