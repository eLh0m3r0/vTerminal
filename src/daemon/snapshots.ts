/**
 * On-disk session snapshots (`sessions/<id>.json`), used to recreate terminals with their old
 * scrollback after a reboot. Writes are atomic (temp file + fsync + rename, mode 0600) and
 * asynchronous; writes and removals of one session run in order, so a removed snapshot never
 * comes back from a write that was still in flight. Every disk error is logged and swallowed so
 * a full disk never crashes the daemon.
 *
 * Format (version 2): one line of JSON metadata, a newline, then the serialised terminal as raw
 * UTF-8 — no JSON escaping of megabytes of escape sequences. Version 1 files (one JSON document
 * with a `serialized` string, written by older daemons) are still read.
 */
import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { mkdir, open, readFile, rename, rm, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import * as v from '@shared/schema';
import { describeError, type Logger } from './log';
import { decodeUtf8, parseLegacySnapshot } from './snapshotParse';

export const SNAPSHOT_VERSION = 2;
/** Serialised terminals larger than this are neither written nor read back. */
export const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;
/** Encoded parts are written in batches of about this size. */
const WRITE_BATCH_BYTES = 1024 * 1024;

const metadataFields = {
  id: v.id(),
  savedAt: v.number({ min: 0 }),
  cwd: v.nullable(v.string({ max: 4096 })),
  file: v.string({ max: 4096 }),
  cols: v.number({ int: true, min: 2, max: 2000 }),
  rows: v.number({ int: true, min: 1, max: 1000 }),
  title: v.string({ max: 10_000 }),
};
const headerSchema = v.object({
  version: v.literal(SNAPSHOT_VERSION),
  ...metadataFields,
  bytes: v.number({ int: true, min: 0, max: MAX_SNAPSHOT_BYTES }),
});
const legacySchema = v.object({
  version: v.literal(1),
  ...metadataFields,
  serialized: v.string({ max: MAX_SNAPSHOT_BYTES }),
});

type Metadata = Omit<v.Infer<typeof legacySchema>, 'version' | 'serialized'>;

/** A snapshot as read back. */
export interface Snapshot extends Metadata {
  readonly serialized: string;
}

/** A snapshot to write: the serialised terminal as parts (joined, the serialisation). */
export interface SnapshotData extends Metadata {
  readonly parts: readonly string[];
  /** Buffer rows the parts cover (not stored). */
  readonly lines: number;
}

export type WriteOutcome = 'written' | 'too-large' | 'failed';

/** What a snapshot file says about its session, without loading the terminal content. */
export type SnapshotHeader = Metadata;

/** Header bytes read to learn about a snapshot (format 2 keeps all metadata in its first line). */
const HEADER_PEEK_BYTES = 64 * 1024;

/**
 * Reads the metadata of `sessions/<id>.json` (format 2: its first line; format 1, one JSON
 * document, only when it is small). Null when missing, unreadable or invalid.
 */
export async function readSnapshotHeader(file: string): Promise<SnapshotHeader | null> {
  let chunk: Buffer;
  try {
    const handle = await open(file, 'r');
    try {
      const buffer = Buffer.alloc(HEADER_PEEK_BYTES);
      const { bytesRead } = await handle.read(buffer, 0, HEADER_PEEK_BYTES, 0);
      chunk = buffer.subarray(0, bytesRead);
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
  try {
    const newline = chunk.indexOf(0x0a);
    const parsed =
      newline >= 0
        ? v.parse(headerSchema, JSON.parse(chunk.toString('utf8', 0, newline)))
        : v.parse(legacySchema, JSON.parse(chunk.toString('utf8')));
    if (!parsed.ok) return null;
    const { id, savedAt, cwd, file: program, cols, rows, title } = parsed.value;
    return { id, savedAt, cwd, file: program, cols, rows, title };
  } catch {
    return null;
  }
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
/** `<id>.json` and `<id>.json.bad`. */
const SNAPSHOT_NAME = /^(.+)\.json(?:\.bad)?$/;
/** A snapshot write's temporary file: `<id>.json.<pid>.<8 hex>.tmp`. */
const TEMP_NAME = /^[A-Za-z0-9_-]{1,64}\.json\.(\d+)\.[0-9a-f]{8}\.tmp$/;
/** Longest stretch spent measuring a snapshot before other work gets a turn. */
const SLICE_MS = 4;

/** UTF-8 size of the parts, measured in time slices (a snapshot can be tens of megabytes). */
export async function byteLength(parts: readonly string[]): Promise<number> {
  let total = 0;
  let sliceStart = performance.now();
  for (const part of parts) {
    total += Buffer.byteLength(part, 'utf8');
    if (performance.now() - sliceStart >= SLICE_MS) {
      await new Promise((resolve) => setImmediate(resolve));
      sliceStart = performance.now();
    }
  }
  return total;
}

export class SnapshotStore {
  /** Per session: the last queued write or removal. */
  private readonly queues = new Map<string, Promise<unknown>>();

  constructor(
    private readonly dir: string,
    private readonly logger: Logger,
  ) {}

  private path(id: string): string {
    if (!ID_PATTERN.test(id)) throw new Error(`invalid session id ${JSON.stringify(id)}`);
    return join(this.dir, `${id}.json`);
  }

  /** Runs `task` after every earlier write or removal of the same session. */
  private enqueue<T>(id: string, task: () => Promise<T>): Promise<T> {
    const result = (this.queues.get(id) ?? Promise.resolve()).then(task, task);
    const settled = result.catch(() => undefined);
    this.queues.set(id, settled);
    void settled.then(() => {
      if (this.queues.get(id) === settled) this.queues.delete(id);
    });
    return result;
  }

  write(snapshot: SnapshotData): Promise<WriteOutcome> {
    return this.enqueue(snapshot.id, () => this.writeNow(snapshot));
  }

  private async writeNow(snapshot: SnapshotData): Promise<WriteOutcome> {
    const target = this.path(snapshot.id);
    const temp = `${target}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const bytes = await byteLength(snapshot.parts);
    if (bytes > MAX_SNAPSHOT_BYTES) return 'too-large';
    const { parts, lines: _lines, ...metadata } = snapshot;
    const header = `${JSON.stringify({ version: SNAPSHOT_VERSION, ...metadata, bytes })}\n`;
    try {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const handle = await open(temp, 'wx', 0o600);
      try {
        // writeFile (from the current position), not write: a nearly full disk takes only a part.
        await handle.writeFile(header);
        // Encoded batch by batch: the awaited writes let other sessions run in between.
        let batch: Buffer[] = [];
        let batchBytes = 0;
        for (const part of parts) {
          const encoded = Buffer.from(part, 'utf8');
          batch.push(encoded);
          batchBytes += encoded.byteLength;
          if (batchBytes >= WRITE_BATCH_BYTES) {
            await handle.writeFile(Buffer.concat(batch));
            batch = [];
            batchBytes = 0;
          }
        }
        if (batchBytes > 0) await handle.writeFile(Buffer.concat(batch));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, target);
      return 'written';
    } catch (error) {
      this.logger.error(`snapshot write failed for ${snapshot.id}: ${describeError(error)}`);
      await rm(temp, { force: true }).catch(() => undefined);
      return 'failed';
    }
  }

  /**
   * Reads (asynchronously) and validates a snapshot. A file that exists but cannot be used —
   * corrupt, too large, unreadable — is reported as `unusable` (and logged); the caller moves it
   * aside so it is not tried again at every start.
   */
  async read(id: string): Promise<Snapshot | 'missing' | 'unusable'> {
    let content: Buffer;
    try {
      // Checked before reading: a huge file is never loaded.
      if ((await stat(this.path(id))).size > MAX_SNAPSHOT_BYTES * 2) {
        this.logger.warn(`snapshot ${id} is too large; not used`);
        return 'unusable';
      }
      content = await readFile(this.path(id));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
      this.logger.warn(`snapshot read failed for ${id}: ${describeError(error)}`);
      return 'unusable';
    }
    const snapshot = await this.parse(content);
    if (!snapshot || snapshot.id !== id) {
      this.logger.warn(`snapshot ${id} is invalid; not used`);
      return 'unusable';
    }
    return snapshot;
  }

  /** Keeps an unusable snapshot as `<id>.json.bad` (one per session) and out of the way. */
  moveAside(id: string): Promise<void> {
    return this.enqueue(id, async () => {
      try {
        await rename(this.path(id), `${this.path(id)}.bad`);
        this.logger.warn(`snapshot ${id} moved aside to ${id}.json.bad`);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          this.logger.warn(`snapshot ${id} could not be moved aside: ${describeError(error)}`);
          await unlink(this.path(id)).catch(() => undefined);
        }
      }
    });
  }

  /** Decodes in pieces with yields: up to 128 MiB, which one toString or JSON.parse would block. */
  private async parse(content: Buffer): Promise<Snapshot | null> {
    const newline = content.indexOf(0x0a);
    try {
      if (newline < 0) {
        const legacy = v.parse(legacySchema, await parseLegacySnapshot(content));
        if (!legacy.ok) return null;
        const { version: _version, ...snapshot } = legacy.value;
        return snapshot;
      }
      const header = v.parse(headerSchema, JSON.parse(content.toString('utf8', 0, newline)));
      if (!header.ok || content.byteLength - newline - 1 !== header.value.bytes) return null;
      const { version: _version, bytes: _bytes, ...metadata } = header.value;
      return { ...metadata, serialized: await decodeUtf8(content.subarray(newline + 1)) };
    } catch {
      return null;
    }
  }

  /** Removes the session's snapshot and a snapshot of it set aside as unusable. */
  remove(id: string): Promise<void> {
    return this.enqueue(id, async () => {
      for (const file of [this.path(id), `${this.path(id)}.bad`]) {
        try {
          await unlink(file);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            this.logger.warn(`snapshot remove failed for ${id}: ${describeError(error)}`);
          }
        }
      }
    });
  }

  /** Every snapshot, set-aside snapshot and temporary file (End All, shutdown with endSessions). */
  async removeAll(): Promise<void> {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    const ids = new Set(this.queues.keys());
    for (const name of names) {
      const match = SNAPSHOT_NAME.exec(name);
      if (match?.[1] && ID_PATTERN.test(match[1])) ids.add(match[1]);
    }
    await Promise.all([...ids].map((id) => this.remove(id)));
    await this.sweepTemporaryFiles(true);
  }

  /**
   * Removes temporary files of snapshot writes that never finished (a crash or power loss in the
   * middle of one): those of other processes at start, all of them when `all`.
   */
  async sweepTemporaryFiles(all = false): Promise<void> {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const match = TEMP_NAME.exec(name);
      if (!match || (!all && Number(match[1]) === process.pid)) continue;
      await unlink(join(this.dir, name)).catch(() => undefined);
    }
  }
}
