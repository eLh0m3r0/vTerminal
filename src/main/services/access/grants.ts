/**
 * Main-issued grants for files outside every workspace root (a ⌘-clicked path in a terminal, a
 * file dropped from Finder, files pasted from Finder's clipboard). A grant is recorded only by
 * main itself, when such a path reaches it through a trusted channel (see pathAccess.ts); the
 * renderer can never add one. Grants persist in `<VTERM_HOME>/grants.json` (written only by
 * main) so restored editor tabs and recent files keep working after a restart; the newest
 * {@link MAX_GRANTS} are kept.
 */
import { readFileSync } from 'node:fs';
import * as v from '@shared/schema';
import type { Logger } from '../../log';
import { writeFileAtomicSync } from '../persistence/atomicFile';

export const MAX_GRANTS = 2000;
const SAVE_DELAY_MS = 1000;

interface StoredGrants {
  readonly version: 1;
  readonly grants: readonly { readonly host: string; readonly path: string }[];
}

const storedSchema = v.object({ version: v.literal(1), grants: v.array(v.unknown()) });
const entrySchema = v.object({ host: v.string({ min: 1, max: 300 }), path: v.canonicalPath() });

const key = (hostId: string, path: string): string => `${hostId}\0${path}`;

/** Only the images of granted markdown files' previews are served, and only this deep. */
const MARKDOWN = /\.(md|markdown|mdown|mkd|mkdn)$/i;
export const IMAGE_DEPTH = 3;

function parentOf(path: string): string {
  const index = path.lastIndexOf('/');
  return index <= 0 ? '/' : path.slice(0, index);
}

export class GrantStore {
  /** Insertion order = age (a renewed grant moves to the end). */
  private readonly grants = new Map<string, { host: string; path: string }>();
  /** Folders of granted markdown files (for the images their previews show), counted. */
  private readonly directories = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly file: string | null,
    private readonly logger: Logger,
    private readonly max = MAX_GRANTS,
  ) {}

  load(): void {
    if (!this.file) return;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        this.logger.warn('grants.json unreadable, starting without grants', String(error));
      return;
    }
    const stored = v.parse(storedSchema, raw);
    if (!stored.ok) {
      this.logger.warn('grants.json has an unknown format, ignored');
      return;
    }
    // Entry by entry: one bad entry (hand-edited file) costs only itself.
    for (const entry of stored.value.grants.slice(-this.max)) {
      const parsed = v.parse(entrySchema, entry);
      if (parsed.ok) this.add(parsed.value.host, parsed.value.path);
    }
  }

  has(hostId: string, path: string): boolean {
    return this.grants.has(key(hostId, path));
  }

  /**
   * True when `path` lies in the folder of a granted markdown file or at most
   * {@link IMAGE_DEPTH} - 1 folders below it (`img/`, `docs/images/`): what its preview shows.
   */
  inGrantedDirectory(hostId: string, path: string): boolean {
    let dir = parentOf(path);
    for (let depth = 0; depth < IMAGE_DEPTH; depth++) {
      if (this.directories.has(key(hostId, dir))) return true;
      if (dir === '/') return false;
      dir = parentOf(dir);
    }
    return false;
  }

  grant(hostId: string, path: string): void {
    if (v.canonicalPathProblem(path) !== null) return;
    this.add(hostId, path);
    this.scheduleSave();
  }

  private add(hostId: string, path: string): void {
    const id = key(hostId, path);
    if (this.grants.has(id)) this.remove(id);
    this.grants.set(id, { host: hostId, path });
    if (MARKDOWN.test(path)) {
      const dir = key(hostId, parentOf(path));
      this.directories.set(dir, (this.directories.get(dir) ?? 0) + 1);
    }
    for (const oldest of this.grants.keys()) {
      if (this.grants.size <= this.max) break;
      this.remove(oldest);
    }
  }

  private remove(id: string): void {
    const entry = this.grants.get(id);
    if (!entry) return;
    this.grants.delete(id);
    if (!MARKDOWN.test(entry.path)) return;
    const dir = key(entry.host, parentOf(entry.path));
    const count = (this.directories.get(dir) ?? 1) - 1;
    if (count > 0) this.directories.set(dir, count);
    else this.directories.delete(dir);
  }

  private scheduleSave(): void {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flushSync();
    }, SAVE_DELAY_MS);
  }

  /** Writes pending changes now (also called at quit). */
  flushSync(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.file) return;
    const stored: StoredGrants = { version: 1, grants: [...this.grants.values()] };
    try {
      writeFileAtomicSync(this.file, JSON.stringify(stored));
    } catch (error) {
      this.logger.error('could not write grants.json', error);
    }
  }

  dispose(): void {
    if (this.timer) this.flushSync();
  }
}
