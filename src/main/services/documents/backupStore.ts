/**
 * Hot-exit backups on disk, written off the main thread's critical path: every save is an
 * asynchronous atomic write (temp + fsync + rename on libuv's pool), at most one in flight per
 * document, newer requests replacing queued ones.
 *
 * Ordering without waiting: each request gets a sequence number and its own file
 * (`<hash>.<seq>.json`; a delete leaves `<hash>.<seq>.deleted` only when it must outlive a write
 * still in flight at quit). The newest file of a document wins when backups are listed, so a slow
 * write that lands after a newer one — or after the synchronous flush at quit — can never bring
 * back older text or a discarded document. Superseded files are removed as soon as the newer one
 * is on disk. `<hash>.json` (no sequence) is the format of earlier versions and counts as oldest.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs';
import { mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import type { Logger } from '../../log';
import { writeFileAtomic, writeFileAtomicSync } from '../persistence/atomicFile';

type Operation =
  | { readonly kind: 'save'; readonly seq: number; readonly json: string }
  | { readonly kind: 'delete'; readonly seq: number };

interface KeyState {
  /** Waiting for the running operation of this key; replaced by newer requests. */
  queued: Operation | null;
  running: boolean;
  /** The operation being written right now (its write may not land before the process ends). */
  current: Operation | null;
  /** Files of this key written by this process that may still exist. */
  readonly files: Set<string>;
}

const FILE = /^([0-9a-f]{40})(?:\.(\d{16}))?\.(json|deleted)$/;
/** Temp files of atomic writes (atomicFile.ts): `.<file>.<pid>.<hex>.tmp`. */
const TEMP = /^\.[0-9a-f]{40}(?:\.\d{16})?\.(?:json|deleted)\.(\d+)\.[0-9a-f]{8}\.tmp$/;

export function backupHash(key: string): string {
  return createHash('sha256').update(key).digest('hex').slice(0, 40);
}

export class BackupStore {
  private readonly keys = new Map<string, KeyState>();
  /** Files already on disk (earlier runs) are known per document, so newer ones replace them. */
  private indexed = false;
  private lastSeq = 0;
  private idle: (() => void)[] = [];

  constructor(
    private readonly dir: string,
    private readonly logger: Logger,
  ) {}

  private nextSeq(): number {
    this.lastSeq = Math.max(this.lastSeq + 1, Date.now() * 1000);
    return this.lastSeq;
  }

  private fileOf(hash: string, seq: number, kind: 'json' | 'deleted'): string {
    return join(this.dir, `${hash}.${String(seq).padStart(16, '0')}.${kind}`);
  }

  private state(hash: string): KeyState {
    let state = this.keys.get(hash);
    if (!state) {
      state = { queued: null, running: false, current: null, files: new Set() };
      this.keys.set(hash, state);
    }
    return state;
  }

  save(key: string, json: string): void {
    this.enqueue(backupHash(key), { kind: 'save', seq: this.nextSeq(), json });
  }

  delete(key: string): void {
    this.enqueue(backupHash(key), { kind: 'delete', seq: this.nextSeq() });
  }

  private index(): void {
    if (this.indexed) return;
    this.indexed = true;
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return;
    }
    for (const name of names) {
      const match = FILE.exec(name);
      if (match?.[1]) this.state(match[1]).files.add(join(this.dir, name));
    }
  }

  private enqueue(hash: string, operation: Operation): void {
    this.index();
    const state = this.state(hash);
    state.queued = operation;
    if (!state.running) void this.run(hash, state);
  }

  private async run(hash: string, state: KeyState): Promise<void> {
    state.running = true;
    try {
      for (let operation = state.queued; operation; operation = state.queued) {
        state.queued = null;
        state.current = operation;
        try {
          await this.apply(hash, state, operation);
        } catch (error) {
          this.logger.error('editor backup write failed', error);
        }
      }
    } finally {
      state.current = null;
      state.running = false;
      if ([...this.keys.values()].every((s) => !s.running)) {
        for (const resolve of this.idle.splice(0)) resolve();
      }
    }
  }

  private async apply(hash: string, state: KeyState, operation: Operation): Promise<void> {
    const older = [...state.files, join(this.dir, `${hash}.json`)];
    if (operation.kind === 'save') {
      await mkdir(this.dir, { recursive: true, mode: 0o700 });
      const file = this.fileOf(hash, operation.seq, 'json');
      await writeFileAtomic(file, operation.json);
      state.files.add(file);
    }
    for (const file of older) {
      await unlink(file).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      });
      state.files.delete(file);
    }
  }

  /** Resolves when no write is running (tests). */
  whenIdle(): Promise<void> {
    if ([...this.keys.values()].every((state) => !state.running)) return Promise.resolve();
    return new Promise((resolve) => this.idle.push(resolve));
  }

  /**
   * At quit: performs every queued request synchronously, and the newest request whose write is
   * still in flight too (the process may end before it lands). A write in flight that lands
   * afterwards writes the same file or loses by sequence number (see the header).
   */
  flushSync(): void {
    for (const [hash, state] of this.keys) {
      const operation = state.queued ?? state.current;
      if (!operation) continue;
      state.queued = null;
      state.current = null;
      try {
        mkdirSync(this.dir, { recursive: true, mode: 0o700 });
        let written: string | null = null;
        if (operation.kind === 'save') {
          written = this.fileOf(hash, operation.seq, 'json');
          writeFileAtomicSync(written, operation.json);
        } else if (state.running) {
          // Must outlive the write in flight.
          writeFileAtomicSync(this.fileOf(hash, operation.seq, 'deleted'), '');
        }
        const older = [...state.files, join(this.dir, `${hash}.json`)].filter((f) => f !== written);
        for (const file of older) {
          try {
            unlinkSync(file);
          } catch {
            // Already gone (or the running write renames it later: it loses by sequence).
          }
        }
      } catch (error) {
        this.logger.error('editor backup flush failed', error);
      }
    }
  }

  /**
   * The newest backup file per document (parsed by the caller); superseded files and deletion
   * markers are removed.
   */
  readNewest(): { file: string; text: string }[] {
    let names: string[];
    try {
      names = readdirSync(this.dir);
    } catch {
      return [];
    }
    const newest = new Map<string, { name: string; seq: number; kind: string }>();
    const stale: string[] = [];
    for (const name of names) {
      // A run that ended in the middle of a write left its temp file.
      const temp = TEMP.exec(name);
      if (temp && Number(temp[1]) !== process.pid) stale.push(name);
      const match = FILE.exec(name);
      if (!match) continue;
      const [, hash = '', seq = '0', kind = 'json'] = match;
      const entry = { name, seq: Number(seq), kind };
      const current = newest.get(hash);
      if (!current || entry.seq > current.seq) {
        if (current) stale.push(current.name);
        newest.set(hash, entry);
      } else stale.push(name);
    }
    const result: { file: string; text: string }[] = [];
    for (const [hash, entry] of newest) {
      if (entry.kind === 'deleted') {
        stale.push(entry.name);
        continue;
      }
      const file = join(this.dir, entry.name);
      this.state(hash).files.add(file);
      try {
        result.push({ file, text: readFileSync(file, 'utf8') });
      } catch (error) {
        this.logger.warn('ignoring unreadable editor backup', { file, error: String(error) });
      }
    }
    for (const name of stale) {
      try {
        unlinkSync(join(this.dir, name));
      } catch {
        // Someone else removed it.
      }
    }
    this.indexed = true;
    return result;
  }
}
