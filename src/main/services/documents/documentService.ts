/**
 * Documents (track M2b): reading, encoding-preserving atomic saves, `HEAD` contents for diffs,
 * change notification and hot-exit backups. Every file access goes through the workspace's
 * Host (`fs` / `exec`), so remote workspaces work through the same code.
 */
import { decodeContent, encodeText, type TextFormat } from '@shared/documents/encoding';
import { LARGE_FILE_BYTES, MAX_FILE_BYTES, parentDirectory } from '@shared/documents/files';
import type { Host } from '@shared/host/types';
import { HostError } from '@shared/host/types';
import {
  documentBackup,
  type DiskStamp,
  type DocumentBackup,
  type HeadResult,
  type HostFacts,
  type ReadResult,
} from '@shared/ipc/services/documents';
import { normalizePath } from '@shared/explorer/paths';
import * as v from '@shared/schema';
import type { Logger } from '../../log';
import { safeGit } from '../git/safeGit';
import { BackupStore } from './backupStore';
import { DocumentWatcher, nodeWatchFactory, type WatchFactory } from './watcher';

export interface DocumentServiceOptions {
  readonly hostFor: (workspaceId: string) => Host;
  readonly backupsDir: string;
  readonly logger: Logger;
  readonly emitChanged: (hostId: string, path: string) => void;
  /** Directory watching for hosts whose `capabilities.watch` is set. */
  readonly watchFactory?: WatchFactory;
}

function isNotFound(error: unknown): boolean {
  return error instanceof HostError && error.code === 'not-found';
}

/**
 * Backups written before paths had to be canonical may name a file as "/x/../a.ts": the text in
 * them must not be lost, so the path (and the document key that ends with it) is normalised.
 */
function canonicalBackup(raw: Record<string, unknown>): Record<string, unknown> {
  const { path, key } = raw;
  if (typeof path !== 'string' || !path.startsWith('/') || path.includes('\0')) return raw;
  const canonical = normalizePath(path);
  if (canonical === path) return raw;
  const rekeyed =
    typeof key === 'string' && key.endsWith(`:${path}`)
      ? `${key.slice(0, key.length - path.length)}${canonical}`
      : key;
  return { ...raw, path: canonical, key: rekeyed };
}

export class DocumentService {
  private readonly watcher: DocumentWatcher;
  private readonly backups: BackupStore;
  /** Host id of each watched path (watching is per host; only watch-capable hosts get one). */
  private readonly watchHosts = new Map<string, string>();
  private watchGeneration = 0;

  constructor(private readonly options: DocumentServiceOptions) {
    this.backups = new BackupStore(options.backupsDir, options.logger);
    this.watcher = new DocumentWatcher(options.watchFactory ?? nodeWatchFactory, (path) => {
      const hostId = this.watchHosts.get(path);
      if (hostId !== undefined) options.emitChanged(hostId, path);
    });
  }

  host(workspaceId: string): HostFacts {
    const host = this.options.hostFor(workspaceId);
    return {
      hostId: host.id,
      openWithDefaultApp: host.capabilities.openWithDefaultApp,
      revealInFinder: host.capabilities.revealInFinder,
      watch: host.capabilities.watch,
    };
  }

  async read(workspaceId: string, path: string, allowLarge: boolean): Promise<ReadResult> {
    const host = this.options.hostFor(workspaceId);
    const hostId = host.id;
    let stat;
    try {
      stat = await host.fs.stat(path);
    } catch (error) {
      if (isNotFound(error)) return { kind: 'missing', hostId };
      throw error;
    }
    if (stat.type === 'directory') return { kind: 'directory', hostId };
    const stamp = { mtimeMs: stat.mtimeMs, size: stat.size };
    if (stat.size > MAX_FILE_BYTES) return { kind: 'too-large', hostId, ...stamp };
    if (stat.size > LARGE_FILE_BYTES && !allowLarge) return { kind: 'large', hostId, ...stamp };
    let bytes: Uint8Array;
    try {
      bytes = await host.fs.readFile(path, {
        maxBytes: allowLarge ? MAX_FILE_BYTES : LARGE_FILE_BYTES,
      });
    } catch (error) {
      if (isNotFound(error)) return { kind: 'missing', hostId };
      // Grew past the limit between stat and read.
      if (error instanceof HostError && error.code === 'too-large')
        return { kind: allowLarge ? 'too-large' : 'large', hostId, ...stamp };
      throw error;
    }
    const decoded = decodeContent(bytes);
    if (decoded.kind === 'binary') return { kind: 'binary', hostId, ...stamp, size: bytes.length };
    return {
      kind: 'text',
      hostId,
      text: decoded.text,
      encoding: decoded.encoding,
      bom: decoded.bom,
      eol: decoded.eol,
      lossy: decoded.lossy,
      mtimeMs: stat.mtimeMs,
      size: bytes.length,
    };
  }

  async write(
    workspaceId: string,
    path: string,
    text: string,
    format: TextFormat,
  ): Promise<DiskStamp> {
    const host = this.options.hostFor(workspaceId);
    await host.fs.writeFile(path, encodeText(text, format), { atomic: true });
    const stat = await host.fs.stat(path);
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  }

  async readBytes(workspaceId: string, path: string): Promise<Uint8Array> {
    const host = this.options.hostFor(workspaceId);
    return host.fs.readFile(path, { maxBytes: MAX_FILE_BYTES });
  }

  async filesExist(workspaceId: string, paths: readonly string[]): Promise<boolean[]> {
    const host = this.options.hostFor(workspaceId);
    return Promise.all(
      paths.map(async (path) => {
        try {
          return (await host.fs.stat(path)).type === 'file';
        } catch {
          return false;
        }
      }),
    );
  }

  /** Nearest existing directory at or above `directory` (a deleted file's folder may be gone). */
  private async existingDirectory(host: Host, directory: string): Promise<string> {
    let current = directory;
    for (;;) {
      try {
        if ((await host.fs.stat(current)).type === 'directory') return current;
      } catch {
        // Keep walking up.
      }
      if (current === '/') return '/';
      current = parentDirectory(current);
    }
  }

  async head(workspaceId: string, path: string): Promise<HeadResult> {
    const host = this.options.hostFor(workspaceId);
    const directory = await this.existingDirectory(host, parentDirectory(path));
    const relative = path.slice(directory === '/' ? 1 : directory.length + 1);
    const git = (args: readonly string[]): ReturnType<Host['exec']> =>
      safeGit(host, ['-C', directory, ...args], { timeoutMs: 20_000 });
    let inside;
    try {
      inside = await git(['rev-parse', '--is-inside-work-tree']);
    } catch (error) {
      if (isNotFound(error)) return { kind: 'no-git' };
      throw error;
    }
    if (inside.exitCode !== 0 || new TextDecoder().decode(inside.stdout).trim() !== 'true')
      return { kind: 'not-a-repo' };
    // `HEAD:./x` is resolved relative to -C; cat-file prints the blob without filters.
    const blob = await git(['cat-file', 'blob', `HEAD:./${relative}`]);
    if (blob.exitCode !== 0) return { kind: 'absent' };
    const decoded = decodeContent(blob.stdout);
    if (decoded.kind === 'binary') return { kind: 'binary' };
    return {
      kind: 'text',
      text: decoded.text,
      encoding: decoded.encoding,
      bom: decoded.bom,
      eol: decoded.eol,
    };
  }

  /** Replaces the watched set (see `documents.watch`). */
  async watch(entries: readonly { workspaceId: string; path: string }[]): Promise<void> {
    const generation = ++this.watchGeneration;
    const resolved: { path: string; locations: string[] }[] = [];
    const hosts = new Map<string, string>();
    for (const { workspaceId, path } of entries) {
      let host: Host;
      try {
        host = this.options.hostFor(workspaceId);
      } catch {
        continue; // Workspace closed meanwhile.
      }
      if (!host.capabilities.watch) continue;
      hosts.set(path, host.id);
      const locations = [path];
      try {
        const real = await host.fs.realpath(path);
        if (real !== path) locations.push(real);
      } catch {
        // Missing file: watching its directory notices when it comes back.
      }
      resolved.push({ path, locations });
    }
    // A newer call superseded this one while realpaths were resolved.
    if (generation !== this.watchGeneration) return;
    this.watchHosts.clear();
    for (const [path, hostId] of hosts) this.watchHosts.set(path, hostId);
    this.watcher.set(resolved);
  }

  watchedDirectories(): string[] {
    return this.watcher.watchedDirectories();
  }

  // --- hot exit -------------------------------------------------------------------------------

  /** Asynchronous; ordered per document (backupStore.ts). */
  saveBackup(backup: DocumentBackup): void {
    this.backups.save(backup.key, JSON.stringify({ version: 1, ...backup }));
  }

  deleteBackup(key: string): void {
    this.backups.delete(key);
  }

  listBackups(): DocumentBackup[] {
    const backups: DocumentBackup[] = [];
    for (const { file, text } of this.backups.readNewest()) {
      try {
        const raw = JSON.parse(text) as Record<string, unknown>;
        const { version, ...rest } = raw;
        const parsed = v.parse(documentBackup, canonicalBackup(rest));
        if (version === 1 && parsed.ok) backups.push(parsed.value);
        else this.options.logger.warn('ignoring unreadable editor backup', { file });
      } catch (error) {
        this.options.logger.warn('ignoring unreadable editor backup', {
          file,
          error: String(error),
        });
      }
    }
    return backups.sort((a, b) => a.savedAt - b.savedAt);
  }

  /** Resolves once every backup write has reached the disk (tests). */
  backupsIdle(): Promise<void> {
    return this.backups.whenIdle();
  }

  dispose(): void {
    this.backups.flushSync();
    this.watcher.dispose();
  }
}
