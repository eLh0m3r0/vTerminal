/**
 * Where each SSH terminal session came from: host (ssh destination), the remote folder it was
 * started in and whether it runs inside remote tmux. The daemon only knows that a session runs
 * `/usr/bin/ssh`; when the layout that showed the session is lost (crash before saving, a state
 * file that could not be read, snapshots after a reboot), this is what lets "Recovered sessions"
 * keep such a terminal on its host — ⌘-clicked paths resolve remotely, Restart reconnects over
 * ssh and closing it ends its remote tmux session. Written only by main, at most
 * {@link MAX_ORIGINS} newest entries, in `<VTERM_HOME>/session-origins.json`; an entry goes when
 * the app ends its session.
 */
import { closeSync, openSync, readFileSync, readSync } from 'node:fs';
import { join } from 'node:path';
import type { RecoveredSession } from '@shared/state/schema';
import * as v from '@shared/schema';
import type { Logger } from '../../log';
import { writeFileAtomicSync } from '../persistence/atomicFile';

export const MAX_ORIGINS = 2000;

export interface SshOrigin {
  readonly host: string;
  /** The remote folder the session was started in (canonical). */
  readonly root: string;
  readonly tmux: boolean;
}

const originSchema = v.object({
  host: v.string({ min: 1, max: 500 }),
  root: v.canonicalPath(),
  tmux: v.boolean(),
});
const storedSchema = v.object({
  version: v.literal(1),
  sessions: v.record(v.unknown(), { maxKeys: MAX_ORIGINS * 2, key: v.id() }),
});

export class SessionOrigins {
  /** Insertion order = age. */
  private readonly origins = new Map<string, SshOrigin>();

  constructor(
    private readonly file: string | null,
    private readonly logger: Logger,
    private readonly max = MAX_ORIGINS,
  ) {}

  load(): void {
    if (!this.file) return;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        this.logger.warn('session-origins.json unreadable, ignored', String(error));
      return;
    }
    const stored = v.parse(storedSchema, raw);
    if (!stored.ok) {
      this.logger.warn('session-origins.json has an unknown format, ignored');
      return;
    }
    // Entry by entry: one bad entry costs only itself.
    for (const [id, value] of Object.entries(stored.value.sessions)) {
      const entry = v.parse(originSchema, value);
      if (entry.ok) this.origins.set(id, entry.value);
    }
    while (this.origins.size > this.max) this.drop();
  }

  get(sessionId: string): SshOrigin | undefined {
    return this.origins.get(sessionId);
  }

  record(sessionId: string, origin: SshOrigin): void {
    this.origins.delete(sessionId);
    this.origins.set(sessionId, origin);
    while (this.origins.size > this.max) this.drop();
    this.save();
  }

  forget(sessionId: string): void {
    if (this.origins.delete(sessionId)) this.save();
  }

  clear(): void {
    if (this.origins.size === 0) return;
    this.origins.clear();
    this.save();
  }

  private drop(): void {
    const oldest = this.origins.keys().next().value;
    if (oldest !== undefined) this.origins.delete(oldest);
  }

  private save(): void {
    if (!this.file) return;
    const sessions = Object.fromEntries(this.origins);
    try {
      writeFileAtomicSync(this.file, `${JSON.stringify({ version: 1, sessions }, null, 2)}\n`);
    } catch (error) {
      this.logger.error('could not save session-origins.json', error);
    }
  }
}

/** Bytes read of a snapshot to learn its program (its first line holds the metadata). */
const HEADER_BYTES = 64 * 1024;

/**
 * What a session of a version-1 recovered workspace was: an SSH session with the host recorded
 * for it, or the program its snapshot (`sessions/<id>.json`, first line) names; null when
 * nothing is known. Synchronous: it runs while state.json is loaded, before the window opens.
 */
export function classifyRecoveredSession(
  sessionId: string,
  origins: SessionOrigins,
  sessionsDir: string,
): RecoveredSession | null {
  const origin = origins.get(sessionId);
  if (origin) return { program: 'ssh', remote: true, host: origin.host };
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(sessionId)) return null;
  let head: string;
  try {
    const fd = openSync(join(sessionsDir, `${sessionId}.json`), 'r');
    try {
      const buffer = Buffer.alloc(HEADER_BYTES);
      const read = readSync(fd, buffer, 0, HEADER_BYTES, 0);
      head = buffer.toString('utf8', 0, read);
    } finally {
      closeSync(fd);
    }
  } catch {
    return null;
  }
  const newline = head.indexOf('\n');
  let file: unknown;
  try {
    file = (JSON.parse(newline >= 0 ? head.slice(0, newline) : head) as { file?: unknown }).file;
  } catch {
    return null;
  }
  if (typeof file !== 'string' || file === '') return null;
  const program = file.slice(file.lastIndexOf('/') + 1).slice(0, 200) || 'terminal';
  return { program, remote: program === 'ssh' };
}
