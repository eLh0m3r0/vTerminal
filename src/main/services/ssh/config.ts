/**
 * Read-only parser for the OpenSSH client configuration (ssh_config(5)), used to offer the
 * user's hosts in the "Add SSH workspace" dialog. It only needs to *list* concrete aliases and
 * show where they point; connecting is always left to the real `ssh`, which reads the file
 * itself. Supported: case-insensitive keywords, `key value` and `key=value`, quoted values,
 * comments, `Host` patterns (wildcards and negation), `Include` with `~`, relative paths and
 * globs (depth-limited, cycle-safe). `Match` blocks are skipped (they cannot be evaluated here).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, posix } from 'node:path';
import { isValidHostName } from '@shared/ssh/target';

export interface ConfigHost {
  readonly alias: string;
  /** Effective values (first obtained value wins, as in ssh). */
  readonly hostName?: string;
  readonly user?: string;
  readonly port?: number;
  /** File that defines the alias (for diagnostics). */
  readonly file: string;
}

export interface ConfigIo {
  /** File content, or null when it cannot be read. */
  readFile(path: string): string | null;
  /** Paths matching a glob pattern (absolute), sorted. */
  glob(pattern: string): string[];
  readonly home: string;
}

/** ssh stops at this include depth (READCONF_MAX_DEPTH). */
const MAX_DEPTH = 16;

/** Splits a config line into words: quotes, backslash escapes, `#` comments, `key=value`. */
export function splitConfigLine(line: string): string[] {
  const words: string[] = [];
  let current = '';
  let inWord = false;
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const c = line.charAt(i);
    if (quote) {
      if (c === quote) {
        quote = null;
      } else if (c === '\\' && quote === '"' && (line[i + 1] === '"' || line[i + 1] === '\\')) {
        current += line.charAt(i + 1);
        i++;
      } else {
        current += c;
      }
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      inWord = true;
      continue;
    }
    if (c === '\\' && i + 1 < line.length) {
      current += line.charAt(i + 1);
      inWord = true;
      i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r') {
      if (inWord) words.push(current);
      current = '';
      inWord = false;
      continue;
    }
    if (c === '#' && !inWord) break;
    current += c;
    inWord = true;
  }
  if (inWord) words.push(current);
  // `Keyword=value` and `Keyword = value` (only the first `=` separates the keyword).
  const first = words[0];
  if (first === undefined) return words;
  const eq = first.indexOf('=');
  if (eq > 0) {
    const rest = first.slice(eq + 1);
    return [first.slice(0, eq), ...(rest !== '' ? [rest] : []), ...words.slice(1)];
  }
  if (words[1] === '=') return [first, ...words.slice(2)];
  if (words[1]?.startsWith('='))
    return [first, words[1].slice(1), ...words.slice(2)].filter((w) => w !== '');
  return words;
}

/** ssh's wildcard match: `*` any run, `?` one character, case-insensitive for host names. */
export function matchPattern(text: string, pattern: string): boolean {
  const t = text.toLowerCase();
  const p = pattern.toLowerCase();
  const memo = new Map<string, boolean>();
  const go = (i: number, j: number): boolean => {
    const key = `${i},${j}`;
    const cached = memo.get(key);
    if (cached !== undefined) return cached;
    let result: boolean;
    if (j === p.length) result = i === t.length;
    else if (p[j] === '*') result = go(i, j + 1) || (i < t.length && go(i + 1, j));
    else if (i < t.length && (p[j] === '?' || p[j] === t[i])) result = go(i + 1, j + 1);
    else result = false;
    memo.set(key, result);
    return result;
  };
  return go(0, 0);
}

/** Does a `Host` line's pattern list apply to `alias`? (Any negated match excludes.) */
export function hostPatternsMatch(alias: string, patterns: readonly string[]): boolean {
  let matched = false;
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (matchPattern(alias, pattern.slice(1))) return false;
    } else if (matchPattern(alias, pattern)) {
      matched = true;
    }
  }
  return matched;
}

const isConcrete = (pattern: string): boolean =>
  !pattern.startsWith('!') && !pattern.includes('*') && !pattern.includes('?');

interface Block {
  readonly patterns: readonly string[];
  readonly options: Map<string, string>;
}

interface ParseState {
  readonly blocks: Block[];
  /** alias → defining file, in order of appearance. */
  readonly aliases: Map<string, string>;
  readonly visited: Set<string>;
}

function expandIncludePath(word: string, io: ConfigIo, baseDir: string): string {
  if (word === '~' || word.startsWith('~/')) return join(io.home, word.slice(1));
  return isAbsolute(word) ? word : join(baseDir, word);
}

function parseFile(
  file: string,
  io: ConfigIo,
  state: ParseState,
  depth: number,
  baseDir: string,
  inherited: Block,
): void {
  if (depth > MAX_DEPTH || state.visited.has(file)) return;
  const text = io.readFile(file);
  if (text === null) return;
  state.visited.add(file);
  let block = inherited;
  let inMatch = false;
  for (const line of text.split('\n')) {
    const words = splitConfigLine(line);
    const keyword = words[0]?.toLowerCase();
    if (keyword === undefined) continue;
    const args = words.slice(1);
    if (keyword === 'host') {
      inMatch = false;
      block = { patterns: args, options: new Map() };
      state.blocks.push(block);
      for (const pattern of args) {
        if (isConcrete(pattern) && isValidHostName(pattern) && !state.aliases.has(pattern))
          state.aliases.set(pattern, file);
      }
      continue;
    }
    if (keyword === 'match') {
      inMatch = true;
      continue;
    }
    if (inMatch) continue;
    if (keyword === 'include') {
      for (const word of args) {
        const pattern = expandIncludePath(word, io, baseDir);
        // Like ssh: the included file's Host lines do not change the context of the lines
        // that follow the Include here.
        for (const path of io.glob(pattern)) parseFile(path, io, state, depth + 1, baseDir, block);
      }
      continue;
    }
    if (!block.options.has(keyword) && args[0] !== undefined) block.options.set(keyword, args[0]);
  }
  state.visited.delete(file);
}

/**
 * Lists concrete host aliases of a config file. `baseDir` resolves relative `Include` paths
 * (~/.ssh for a user config, as ssh does).
 */
export function parseSshConfig(file: string, io: ConfigIo, baseDir: string): ConfigHost[] {
  // Options before the first Host line apply to every host (an implicit `Host *`).
  const global: Block = { patterns: ['*'], options: new Map() };
  const state: ParseState = { blocks: [global], aliases: new Map(), visited: new Set() };
  parseFile(file, io, state, 0, baseDir, global);
  const hosts: ConfigHost[] = [];
  for (const [alias, definedIn] of state.aliases) {
    const effective = new Map<string, string>();
    for (const block of state.blocks) {
      if (!hostPatternsMatch(alias, block.patterns)) continue;
      for (const [key, value] of block.options) if (!effective.has(key)) effective.set(key, value);
    }
    const port = Number(effective.get('port'));
    const hostName = effective.get('hostname')?.replaceAll('%h', alias);
    const user = effective.get('user');
    hosts.push({
      alias,
      file: definedIn,
      ...(hostName !== undefined ? { hostName } : {}),
      ...(user !== undefined ? { user } : {}),
      ...(Number.isInteger(port) && port > 0 && port < 65_536 ? { port } : {}),
    });
  }
  return hosts;
}

// ---------------------------------------------------------------------------------------------
// Real file system access (read-only)
// ---------------------------------------------------------------------------------------------

const hasWildcard = (segment: string): boolean => /[*?[]/.test(segment);

function segmentRegex(segment: string): RegExp {
  let source = '';
  for (let i = 0; i < segment.length; i++) {
    const c = segment.charAt(i);
    if (c === '*') source += '[^/]*';
    else if (c === '?') source += '[^/]';
    else if (c === '[') {
      const close = segment.indexOf(']', i + 1);
      if (close < 0) source += '\\[';
      else {
        const body = segment
          .slice(i + 1, close)
          .replace(/^!/, '^')
          .replaceAll('\\', '\\\\');
        source += `[${body}]`;
        i = close;
      }
    } else source += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

/** Minimal glob(3) for Include: `*`, `?`, `[…]` per path segment; hidden files need a dot. */
export function globPaths(pattern: string, list: (dir: string) => string[] | null): string[] {
  const segments = pattern.split('/').filter((s, i) => s !== '' || i === 0);
  let current = [segments[0] === '' ? '/' : (segments[0] ?? '')];
  for (const segment of segments.slice(1)) {
    const next: string[] = [];
    for (const dir of current) {
      if (!hasWildcard(segment)) {
        next.push(posix.join(dir, segment));
        continue;
      }
      const regex = segmentRegex(segment);
      for (const name of (list(dir) ?? []).sort()) {
        if (name.startsWith('.') && !segment.startsWith('.')) continue;
        if (regex.test(name)) next.push(posix.join(dir, name));
      }
    }
    current = next;
  }
  return current;
}

export const nodeConfigIo: ConfigIo = {
  readFile: (path) => {
    try {
      return readFileSync(path, 'utf8');
    } catch {
      return null;
    }
  },
  glob: (pattern) =>
    globPaths(pattern, (dir) => {
      try {
        return readdirSync(dir);
      } catch {
        return null;
      }
    }),
  home: homedir(),
};

export interface SshConfigLocation {
  /** The file to read. */
  readonly file: string;
  /** Passed to every ssh invocation as `-F` (tests), or null for ssh's own defaults. */
  readonly override: string | null;
  readonly baseDir: string;
}

/** `VTERM_SSH_CONFIG` (tests, never ~/.ssh) or the user's ~/.ssh/config. */
export function sshConfigLocation(env: NodeJS.ProcessEnv, home: string): SshConfigLocation {
  const override = env.VTERM_SSH_CONFIG;
  if (override !== undefined && override !== '' && isAbsolute(override)) {
    return { file: override, override, baseDir: posix.dirname(override) };
  }
  return { file: join(home, '.ssh', 'config'), override: null, baseDir: join(home, '.ssh') };
}
