/**
 * Best-effort text search and file listing on a remote host without ripgrep, through
 * `Host.exec` only (SPEC §7): `grep -rIn` and `find` fallbacks used by the search service, which
 * reports the tool used so the UI can say so (`ssh.remote.*`). Results are capped. (Git status
 * is host-agnostic: `git/gitStatus.ts` runs `git` through any Host.)
 *
 * User data (queries, globs) is only ever passed as separate arguments, never spliced into a
 * script: the fixed pipelines below receive it as positional parameters ("$1", "$2").
 */
import { HostError, type Host } from '@shared/host/types';

export const DEFAULT_FILE_LIMIT = 20_000;
export const DEFAULT_MATCH_LIMIT = 2_000;
const MAX_OUTPUT = 32 * 1024 * 1024;

const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

export interface RemoteFileList {
  /** Paths relative to the root. */
  readonly files: readonly string[];
  readonly tool: 'rg' | 'find';
  readonly truncated: boolean;
}

/** Whether a program is on the remote PATH. */
export async function hasRemoteProgram(host: Host, name: string): Promise<boolean> {
  const result = await host.exec('/bin/sh', ['-c', 'command -v "$1" >/dev/null 2>&1', 'sh', name]);
  return result.exitCode === 0;
}

/** Files below `root` for quick open: `rg --files` (honours .gitignore), else `find`. */
export async function remoteListFiles(
  host: Host,
  root: string,
  limit = DEFAULT_FILE_LIMIT,
): Promise<RemoteFileList> {
  const tool: RemoteFileList['tool'] = (await hasRemoteProgram(host, 'rg')) ? 'rg' : 'find';
  const script =
    tool === 'rg'
      ? 'rg --files --no-config --hidden --no-require-git --glob "!.git" 2>/dev/null | head -n "$1"'
      : 'find . -name .git -prune -o -type f -print 2>/dev/null | sed "s|^\\./||" | head -n "$1"';
  const result = await host.exec('/bin/sh', ['-c', script, 'sh', String(limit + 1)], {
    cwd: root,
    maxOutputBytes: MAX_OUTPUT,
    timeoutMs: 60_000,
  });
  const files = decode(result.stdout)
    .split('\n')
    .filter((line) => line !== '');
  return { files: files.slice(0, limit), tool, truncated: files.length > limit };
}

export interface RemoteSearchOptions {
  readonly caseSensitive?: boolean;
  readonly wholeWord?: boolean;
  readonly regex?: boolean;
  /** Keeps only matches in these files (relative path → wanted), e.g. the include/exclude globs. */
  readonly filter?: (relative: string) => boolean;
  /** The search item's globs (`splitGlobs` form), given to the tool where it understands them. */
  readonly include?: readonly string[];
  readonly exclude?: readonly string[];
  /** Each match as soon as it was read (in output order: one file's matches together). */
  readonly onMatch?: (match: RemoteMatch) => void;
  readonly limit?: number;
  readonly signal?: AbortSignal;
}

export interface RemoteMatch {
  readonly path: string;
  readonly line: number;
  readonly text: string;
}

export interface RemoteSearchResult {
  readonly matches: readonly RemoteMatch[];
  readonly tool: 'rg' | 'grep';
  readonly truncated: boolean;
  /** The regular expression was rejected (the tool's message); there are no matches then. */
  readonly invalidPattern?: string;
}

/** Parses `path:line:text` lines (`--null` separates the path, so paths may contain colons). */
export function parseMatches(output: string): RemoteMatch[] {
  const matches: RemoteMatch[] = [];
  for (const line of output.split('\n')) {
    const nul = line.indexOf('\0');
    if (nul < 0) continue;
    const rest = line.slice(nul + 1);
    const colon = rest.indexOf(':');
    const number = Number(rest.slice(0, colon));
    if (colon < 0 || !Number.isInteger(number)) continue;
    matches.push({
      path: line.slice(0, nul).replace(/^\.\//, ''),
      line: number,
      text: rest.slice(colon + 1).slice(0, 500),
    });
  }
  return matches;
}

/** Full-text search below `root`: ripgrep when present, else `grep -rIn`. */
/** Longest output line kept while streaming (a minified file's line is skipped beyond it). */
const MAX_LINE_BYTES = 1024 * 1024;

/**
 * Full-text search below `root`: ripgrep when present, else `grep -rIn`. The output is streamed
 * (read only as fast as it is parsed) and the search is stopped once `limit` matches passed the
 * filter, so a common term never piles up output in main. Exclude globs without a "/" are given
 * to grep itself (an excluded vendor folder is not even read), all globs to rg; `filter`
 * decides the rest.
 */
export async function remoteSearch(
  host: Host,
  root: string,
  query: string,
  options: RemoteSearchOptions = {},
): Promise<RemoteSearchResult> {
  if (query === '') return { matches: [], tool: 'rg', truncated: false };
  const limit = options.limit ?? DEFAULT_MATCH_LIMIT;
  const tool: RemoteSearchResult['tool'] = (await hasRemoteProgram(host, 'rg')) ? 'rg' : 'grep';
  const rg = tool === 'rg';
  if (options.regex) {
    // Errors of the search itself are not visible through the pipeline (unreadable files make
    // noise too): a rejected expression is found by trying it on an empty input first.
    const check = await host.exec(
      '/bin/sh',
      ['-c', `${rg ? 'rg' : 'grep -E'} -e "$1" /dev/null`, 'sh', query],
      { timeoutMs: 20_000, ...(options.signal ? { signal: options.signal } : {}) },
    );
    if (check.exitCode !== 0 && check.exitCode !== 1) {
      const message = decode(check.stderr).trim() || `invalid regular expression: ${query}`;
      return { matches: [], tool, truncated: false, invalidPattern: message };
    }
  }
  const flags = [
    ...(options.caseSensitive ? [] : ['-i']),
    ...(options.wholeWord ? ['-w'] : []),
    ...(options.regex ? (rg ? [] : ['-E']) : ['-F']),
  ];
  const globs = rg
    ? [
        ...(options.include ?? []).flatMap((glob) => ['--glob', glob]),
        ...(options.exclude ?? []).flatMap((glob) => ['--glob', `!${glob}`]),
      ]
    : (options.exclude ?? [])
        .filter((glob) => !glob.includes('/'))
        .flatMap((glob) => [`--exclude=${glob}`, `--exclude-dir=${glob}`]);
  const script = rg
    ? 'rg --line-number --no-heading --null --color never --max-columns 500 "$@" 2>/dev/null'
    : 'grep -rIn --null --exclude-dir=.git "$@" 2>/dev/null';
  const stopped = new AbortController();
  const onAbort = (): void => {
    stopped.abort();
  };
  options.signal?.addEventListener('abort', onAbort, { once: true });
  const matches: RemoteMatch[] = [];
  const decoder = new TextDecoder();
  // Changed from callbacks (an object, so the compiler does not narrow them away).
  const stream = { pending: '', skipping: false, truncated: false };
  const take = (line: string): void => {
    if (stream.truncated) return;
    for (const match of parseMatches(line)) {
      if (options.filter && !options.filter(match.path)) continue;
      if (matches.length >= limit) {
        stream.truncated = true;
        stopped.abort();
        return;
      }
      matches.push(match);
      options.onMatch?.(match);
    }
  };
  try {
    await host.exec('/bin/sh', ['-c', script, 'sh', ...flags, ...globs, '-e', query, '--', '.'], {
      cwd: root,
      maxOutputBytes: MAX_OUTPUT,
      timeoutMs: 120_000,
      signal: stopped.signal,
      onStdout: (chunk) => {
        stream.pending += decoder.decode(chunk, { stream: true });
        let newline = stream.pending.indexOf('\n');
        while (newline >= 0) {
          if (!stream.skipping) take(stream.pending.slice(0, newline));
          stream.skipping = false;
          stream.pending = stream.pending.slice(newline + 1);
          newline = stream.pending.indexOf('\n');
        }
        if (stream.pending.length > MAX_LINE_BYTES) {
          stream.pending = '';
          stream.skipping = true;
        }
      },
    });
    if (!stream.skipping && stream.pending !== '') take(stream.pending);
  } catch (error) {
    // Stopped at the limit: what was read is the result.
    if (!(stream.truncated && error instanceof HostError && error.code === 'aborted')) throw error;
  } finally {
    options.signal?.removeEventListener('abort', onAbort);
  }
  return { matches, tool, truncated: stream.truncated };
}
