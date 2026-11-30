/**
 * Workspace search (⇧⌘F) and the quick-open file list, backed by ripgrep.
 *
 * On the local host the bundled rg is spawned directly and its JSON output is streamed to the
 * renderer in small batches; on other hosts (SSH) `rg` is run through `Host.exec` (best effort,
 * buffered); when the host has no rg, `grep -rIn` is used instead and the summary says so
 * (`notice`), and quick open falls back to `find` (`FileList.tool`). A new search never waits
 * for an old one: each has an id and can be cancelled at any time.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import type { Host } from '@shared/host/types';
import { HostError } from '@shared/host/types';
import type {
  FileList,
  SearchFileResult,
  SearchNotice,
  SearchProblem,
  SearchQuery,
  SearchSummary,
} from '@shared/ipc/services/search';
import type { Logger } from '../../log';
import { isWorkInProgressPath } from '@shared/explorer/paths';
import { remoteListFiles, remoteSearch, type RemoteMatch } from '../ssh/remoteTools';
import { globFilter, grepResults } from './grepResults';
import type { RootSubscription, RootWatchers } from '../fs/rootWatchers';
import { RgJsonParser } from './rgJson';
import { fileListArgs, searchArgs, splitGlobs, stripDotSlash } from './ripgrep';

/** Total matches after which a search stops and reports `truncated`. */
export const MAX_SEARCH_MATCHES = 10_000;
/** Files kept in a quick-open list. */
export const MAX_LISTED_FILES = 250_000;
const BATCH_MS = 40;
const LIST_TIMEOUT_MS = 60_000;

export interface SearchSink {
  results(searchId: string, files: SearchFileResult[]): void;
  done(searchId: string, summary: SearchSummary): void;
  filesChanged(root: string): void;
}

export interface SearchServiceOptions {
  /** Absolute path of the bundled rg. */
  readonly rgPath: string;
  /** The host whose processes run on this machine (gets the streaming, bundled-rg path). */
  readonly localHost: Host;
  readonly env: () => Record<string, string>;
  readonly logger: Logger;
  readonly sink: SearchSink;
  /** The shared per-root watchers (one FSEvents stream per root, also used by the explorer). */
  readonly watchers: RootWatchers;
}

interface RunningSearch {
  cancel(): void;
}

interface ListedRoot {
  files: readonly string[];
  truncated: boolean;
  stale: boolean;
  tool: 'rg' | 'find';
  refreshing: Promise<void> | null;
  /** Subscribed to the root's watcher only while quick open is in use (see `keepWatching`). */
  watcher: RootSubscription | null;
  idleTimer: NodeJS.Timeout | null;
  usedAt: number;
  listedAt: number;
  /** Debounced refresh after file system events while quick open is in use. */
  refreshTimer: NodeJS.Timeout | null;
}

const MAX_CACHED_ROOTS = 16;
const REVALIDATE_MS = 3000;
const ACTIVE_USE_MS = 60_000;
const REFRESH_DEBOUNCE_MS = 250;

function problemFrom(stderr: string, exitCode: number | null): SearchProblem | undefined {
  if (exitCode === 0 || exitCode === 1) return undefined;
  const message = stderr.trim().split('\n').slice(0, 6).join('\n');
  if (/regex parse error|error parsing glob|unclosed|invalid/i.test(stderr))
    return { kind: 'invalid-pattern', message };
  return message ? { kind: 'failed', message } : undefined;
}

export class SearchService {
  private readonly running = new Map<string, RunningSearch>();
  private readonly roots = new Map<string, ListedRoot>();
  private disposed = false;

  constructor(private readonly options: SearchServiceOptions) {}

  start(searchId: string, host: Host, root: string, query: SearchQuery): void {
    this.cancel(searchId);
    const startedAt = Date.now();
    let files = 0;
    let matches = 0;
    let truncated = false;
    let batch: SearchFileResult[] = [];
    let timer: NodeJS.Timeout | null = null;
    let finished = false;
    const flush = (): void => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (batch.length === 0) return;
      const out = batch;
      batch = [];
      this.options.sink.results(searchId, out);
    };
    let notice: SearchNotice | undefined;
    const finish = (problem?: SearchProblem): void => {
      if (finished) return;
      finished = true;
      this.running.delete(searchId);
      flush();
      this.options.sink.done(searchId, {
        files,
        matches,
        truncated,
        elapsedMs: Date.now() - startedAt,
        ...(problem ? { problem } : {}),
        ...(notice ? { notice } : {}),
      });
    };
    let stop = (): void => undefined;
    const parser = new RgJsonParser({
      resolvePath: (path) => `${root === '/' ? '' : root}/${stripDotSlash(path)}`,
      onFile: (file, count) => {
        // ripgrep already skips them (globs); a race with a save can still name one.
        if (isWorkInProgressPath(file.path)) return;
        files++;
        matches += count;
        batch.push(file);
        timer ??= setTimeout(flush, BATCH_MS);
      },
      // Counted while parsing, so a single huge file cannot run past the cap.
      maxMatches: MAX_SEARCH_MATCHES,
      onLimit: () => {
        truncated = true;
        stop();
      },
    });
    const args = searchArgs(query);

    if (host === this.options.localHost) {
      const child: ChildProcess = spawn(this.options.rgPath, args, {
        cwd: root,
        env: this.options.env(),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stderr = '';
      let cancelled = false;
      stop = () => {
        child.kill('SIGTERM');
      };
      this.running.set(searchId, {
        cancel: () => {
          cancelled = true;
          finished = true;
          if (timer) clearTimeout(timer);
          child.kill('SIGTERM');
        },
      });
      child.stdout?.setEncoding('utf8');
      child.stdout?.on('data', (chunk: string) => {
        if (!cancelled) parser.push(chunk);
      });
      child.stderr?.setEncoding('utf8');
      child.stderr?.on('data', (chunk: string) => {
        if (stderr.length < 16_384) stderr += chunk;
      });
      child.on('error', (error) => {
        this.options.logger.error('ripgrep failed to start', error);
        finish({ kind: 'unavailable', message: error.message });
      });
      child.on('close', (code) => {
        if (cancelled) return;
        parser.end();
        finish(truncated ? undefined : problemFrom(stderr, code));
      });
      return;
    }

    const controller = new AbortController();
    this.running.set(searchId, {
      cancel: () => {
        finished = true;
        controller.abort();
      },
    });
    stop = () => {
      controller.abort();
    };
    // Streamed like the local search: output is parsed as it arrives (the pipe is read only as
    // fast as that), the same match cap stops the remote process, main never holds it all.
    const decoder = new TextDecoder();
    host
      .exec('rg', args, {
        cwd: root,
        signal: controller.signal,
        timeoutMs: 120_000,
        onStdout: (chunk) => {
          if (!finished) parser.push(decoder.decode(chunk, { stream: true }));
        },
      })
      .then((result) => {
        parser.push(decoder.decode());
        parser.end();
        finish(
          truncated
            ? undefined
            : problemFrom(new TextDecoder().decode(result.stderr), result.exitCode),
        );
      })
      .catch(async (error: unknown) => {
        if (error instanceof HostError && error.code === 'aborted') {
          if (truncated) finish();
          return;
        }
        // `rg` itself is missing (a missing root names the directory instead).
        if (error instanceof HostError && error.code === 'not-found' && error.path !== root) {
          // No ripgrep on the host: grep, streamed with the same cap (the summary says so).
          notice = { kind: 'grep-fallback', limit: MAX_SEARCH_MATCHES };
          const include = splitGlobs(query.include);
          const exclude = splitGlobs(query.exclude);
          const filter = globFilter(include, exclude);
          // grep reports one file's lines together: a file is complete when the next begins.
          let current: RemoteMatch[] = [];
          const emit = (): void => {
            for (const file of grepResults(root, current, query)) {
              if (isWorkInProgressPath(file.path)) continue;
              files++;
              matches += file.lines.length;
              batch.push(file);
              timer ??= setTimeout(flush, BATCH_MS);
            }
            current = [];
          };
          const fallback = await remoteSearch(host, root, query.text, {
            caseSensitive: query.caseSensitive,
            wholeWord: query.wholeWord,
            regex: query.regex,
            include,
            exclude,
            ...(filter ? { filter } : {}),
            limit: MAX_SEARCH_MATCHES,
            signal: controller.signal,
            onMatch: (match) => {
              if (current.length > 0 && current[0]?.path !== match.path) emit();
              current.push(match);
            },
          });
          if (finished) return;
          if (fallback.invalidPattern !== undefined) {
            finish({ kind: 'invalid-pattern', message: fallback.invalidPattern });
            return;
          }
          emit();
          truncated = fallback.truncated;
          finish();
          return;
        }
        throw error;
      })
      .catch((error: unknown) => {
        if (error instanceof HostError && error.code === 'aborted') return;
        const message = error instanceof Error ? error.message : String(error);
        finish({
          kind: error instanceof HostError && error.code === 'not-found' ? 'unavailable' : 'failed',
          message,
        });
      });
  }

  cancel(searchId: string): void {
    const running = this.running.get(searchId);
    if (!running) return;
    this.running.delete(searchId);
    running.cancel();
  }

  /**
   * Files under `root` (respecting ignore files). Answers from the cache when it has one; a
   * cached list that may be outdated is returned with `stale` while a refresh runs, after which
   * `filesChanged(root)` is emitted.
   */
  async listFiles(host: Host, root: string): Promise<FileList> {
    const key = `${host.id}\0${root}`;
    const cached = this.roots.get(key);
    if (cached) {
      cached.usedAt = Date.now();
      this.keepWatching(host, root, cached);
      // Watcher events can lag behind a file created just before quick open: lists older
      // than a few seconds are refreshed in the background too (stale-while-revalidate).
      const outdated = cached.stale || Date.now() - cached.listedAt > REVALIDATE_MS;
      const stale = outdated || cached.refreshing !== null;
      if (outdated && !cached.refreshing) {
        cached.refreshing = this.refresh(host, root, cached)
          .then(() => {
            cached.refreshing = null;
            this.options.sink.filesChanged(root);
          })
          .catch((error: unknown) => {
            // Keep serving the previous list; the next open retries.
            cached.refreshing = null;
            cached.stale = true;
            this.options.logger.warn('refreshing the quick-open file list failed', {
              root,
              error: String(error),
            });
          });
      }
      return { files: cached.files, truncated: cached.truncated, stale, tool: cached.tool };
    }
    const entry: ListedRoot = {
      files: [],
      truncated: false,
      stale: true,
      tool: 'rg',
      refreshing: null,
      watcher: null,
      idleTimer: null,
      usedAt: Date.now(),
      listedAt: 0,
      refreshTimer: null,
    };
    this.roots.set(key, entry);
    this.evictRoots();
    entry.refreshing = this.refresh(host, root, entry);
    try {
      await entry.refreshing;
    } catch (error) {
      this.roots.delete(key);
      this.stopWatching(entry);
      throw error;
    } finally {
      entry.refreshing = null;
    }
    // Evicted while listing: nothing may watch for an entry that is gone.
    if (this.roots.get(key) === entry) this.keepWatching(host, root, entry);
    return { files: entry.files, truncated: entry.truncated, stale: false, tool: entry.tool };
  }

  private async refresh(host: Host, root: string, entry: ListedRoot): Promise<void> {
    // Cleared before listing: changes that happen while rg runs mark the result stale again.
    entry.stale = false;
    if (host !== this.options.localHost) {
      // Remote: rg when installed, else find (capped; the quick-open footer says so).
      const listed = await remoteListFiles(host, root);
      entry.files = listed.files.filter((file) => !isWorkInProgressPath(file));
      entry.truncated = listed.truncated;
      entry.tool = listed.tool;
      entry.listedAt = Date.now();
      return;
    }
    const result = await host.exec(this.options.rgPath, fileListArgs(), {
      cwd: root,
      timeoutMs: LIST_TIMEOUT_MS,
      maxOutputBytes: 128 * 1024 * 1024,
    });
    if (result.exitCode !== 0 && result.exitCode !== 1) {
      const stderr = new TextDecoder().decode(result.stderr).trim();
      // Partial listings (unreadable subfolders) are still useful; only fail without output.
      if (result.stdout.length === 0) throw new HostError('io', stderr || 'rg --files failed');
    }
    const lines = new TextDecoder().decode(result.stdout).split('\n');
    const files: string[] = [];
    for (const line of lines) {
      if (line === '' || isWorkInProgressPath(line)) continue;
      if (files.length >= MAX_LISTED_FILES) {
        entry.truncated = true;
        break;
      }
      files.push(stripDotSlash(line));
    }
    entry.files = files;
    entry.listedAt = Date.now();
    if (files.length < MAX_LISTED_FILES) entry.truncated = false;
  }

  /**
   * While quick open is in use (list asked for in the last moments), changes refresh the list
   * right away (debounced) and `filesChanged` tells the renderer; otherwise the list is only
   * marked stale and refreshed on the next request.
   */
  private refreshSoon(host: Host, root: string, entry: ListedRoot): void {
    if (Date.now() - entry.usedAt > ACTIVE_USE_MS || entry.refreshTimer) return;
    entry.refreshTimer = setTimeout(() => {
      entry.refreshTimer = null;
      if (entry.refreshing || this.disposed) return;
      entry.refreshing = this.refresh(host, root, entry)
        .then(() => {
          this.options.sink.filesChanged(root);
        })
        .catch((error: unknown) => {
          entry.stale = true;
          this.options.logger.warn('refreshing the quick-open file list failed', {
            root,
            error: String(error),
          });
        })
        .finally(() => {
          entry.refreshing = null;
        });
    }, REFRESH_DEBOUNCE_MS);
  }

  /**
   * While quick open is in use the list follows the file system (shared root watcher); after
   * ACTIVE_USE_MS without a request the subscription is dropped and the list counts as stale, so
   * nothing watches a root nobody looks at (the next request revalidates it anyway).
   */
  private keepWatching(host: Host, root: string, entry: ListedRoot): void {
    if (this.disposed || !host.capabilities.watch) return;
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = setTimeout(() => {
      entry.idleTimer = null;
      this.stopWatching(entry);
      entry.stale = true;
    }, ACTIVE_USE_MS);
    if (entry.watcher) return;
    try {
      entry.watcher = this.options.watchers.subscribe(
        host,
        root,
        (paths) => {
          // Changes inside .git (every git command) do not change the file list.
          const prefix = root === '/' ? '/' : `${root}/`;
          const relevant = paths.some((path) => {
            const relative = path.startsWith(prefix) ? path.slice(prefix.length) : path;
            return relative !== '.git' && !relative.startsWith('.git/');
          });
          if (!relevant) return;
          entry.stale = true;
          this.refreshSoon(host, root, entry);
        },
        () => {
          entry.watcher = null;
          entry.stale = true;
        },
      );
    } catch (error) {
      this.options.logger.warn('cannot watch workspace root for quick open', {
        root,
        error: String(error),
      });
    }
  }

  private stopWatching(entry: ListedRoot): void {
    entry.watcher?.close();
    entry.watcher = null;
    if (entry.idleTimer) clearTimeout(entry.idleTimer);
    entry.idleTimer = null;
  }

  private evictRoots(): void {
    if (this.roots.size <= MAX_CACHED_ROOTS) return;
    const oldest = [...this.roots].sort((a, b) => a[1].usedAt - b[1].usedAt)[0];
    if (!oldest) return;
    this.stopWatching(oldest[1]);
    if (oldest[1].refreshTimer) clearTimeout(oldest[1].refreshTimer);
    this.roots.delete(oldest[0]);
  }

  dispose(): void {
    this.disposed = true;
    for (const id of [...this.running.keys()]) this.cancel(id);
    for (const entry of this.roots.values()) {
      this.stopWatching(entry);
      if (entry.refreshTimer) clearTimeout(entry.refreshTimer);
    }
    this.roots.clear();
  }
}
