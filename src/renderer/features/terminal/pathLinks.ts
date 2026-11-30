/**
 * Detects file-path-like tokens in a terminal line for ⌘-click ("path:line:col" opens an editor).
 * Pure and conservative: a token is a candidate when it contains a slash or is `name.ext` with a
 * position. Recognised forms:
 *   path  path:12  path:12:5  path(12)  path(12,5)  "quoted path":12  'q p'  ~/notes.md
 *   File "/x/y.py", line 12   (Python tracebacks)
 * Existence is checked only when a link is hovered or activated, never while scanning output.
 */
export interface PathCandidate {
  /** 0-based start column and exclusive end column in the line text. */
  readonly start: number;
  readonly end: number;
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
}

const CHARS = String.raw`[\w.@%+~-]`;
const TOKEN = new RegExp(
  String.raw`(?:~|\.{1,2})?\/?${CHARS}+(?:\/${CHARS}+)*\/?(?::\d+(?::\d+)?|\(\d+(?:,\s?\d+)?\))?`,
  'g',
);
const QUOTED = /(["'])((?:~|\.{1,2})?\/?[^"'\n\0]*?)\1(?::(\d+)(?::(\d+))?|, line (\d+))?/g;
const URL = /[a-z][a-z0-9+.-]*:\/\/\S+/gi;
const POSITION = /^(.*?)(?::(\d+)(?::(\d+))?|\((\d+)(?:,\s?(\d+))?\))?$/;

function looksLikeFile(path: string): boolean {
  return /\.[A-Za-z0-9]{1,8}$/.test(path);
}

function candidate(
  start: number,
  end: number,
  path: string,
  line: string | undefined,
  column: string | undefined,
): PathCandidate {
  return {
    start,
    end,
    path,
    ...(line !== undefined ? { line: Number(line) } : {}),
    ...(column !== undefined ? { column: Number(column) } : {}),
  };
}

export function findPathCandidates(text: string): PathCandidate[] {
  const out: PathCandidate[] = [];
  // URLs are handled by the web-links provider; never report a path inside one.
  const taken = [...text.matchAll(URL)].map((m) => [m.index, m.index + m[0].length] as const);
  const overlaps = (start: number, end: number): boolean =>
    taken.some(([from, to]) => start < to && end > from);

  for (const match of text.matchAll(QUOTED)) {
    const path = match[2] ?? '';
    const start = match.index;
    const end = start + match[0].length;
    const hasPosition = match[3] !== undefined || match[5] !== undefined;
    if (!path.includes('/') && !(hasPosition && looksLikeFile(path))) continue;
    if (/^\/+$/.test(path) || path.trim() !== path || overlaps(start, end)) continue;
    out.push(candidate(start, end, path, match[3] ?? match[5], match[4]));
    taken.push([start, end]);
  }

  for (const match of text.matchAll(TOKEN)) {
    // Trailing punctuation is almost never part of the path ("see src/a.ts.").
    const token = match[0].replace(/[.,]+$/, '');
    const start = match.index;
    const end = start + token.length;
    const position = POSITION.exec(token);
    const path = position?.[1] ?? token;
    const line = position?.[2] ?? position?.[4];
    const column = position?.[3] ?? position?.[5];
    if (!path.includes('/') && !(line !== undefined && looksLikeFile(path))) continue;
    if (/^\/+$/.test(path) || overlaps(start, end)) continue;
    out.push(candidate(start, end, path, line, column));
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The path a selection names, if it is one (a single line that is a path, with a position). */
export function selectionPath(selection: string): PathCandidate | null {
  const text = selection.trim();
  if (text === '' || text.includes('\n') || text.length > 1024) return null;
  const [first] = findPathCandidates(text);
  if (first && first.start === 0 && first.end === text.length) return first;
  // A bare file name ("notes.md") is a path too when the user selected exactly that.
  return /^[\w.@%+~-]+\.[A-Za-z0-9]{1,8}$/.test(text)
    ? { start: 0, end: text.length, path: text }
    : null;
}

/** Resolves a candidate against the terminal's cwd and the user's home ("~/…"). */
export function resolveCandidatePath(path: string, cwd: string, home: string): string {
  const base =
    path === '~'
      ? home
      : path.startsWith('~/')
        ? `${home}/${path.slice(2)}`
        : path.startsWith('/')
          ? path
          : `${cwd}/${path}`;
  const parts: string[] = [];
  for (const part of base.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

/**
 * Remembers recent existence checks for a few seconds, so moving the mouse over the same output
 * does not ask main again for every hover.
 */
export class ExistenceCache {
  private readonly entries = new Map<string, { exists: boolean; at: number }>();

  constructor(
    private readonly check: (paths: readonly string[]) => Promise<boolean[]>,
    private readonly ttlMs = 4000,
    private readonly now: () => number = Date.now,
  ) {}

  async exists(paths: readonly string[]): Promise<boolean[]> {
    const time = this.now();
    const unknown = [...new Set(paths)].filter((path) => {
      const entry = this.entries.get(path);
      return !entry || time - entry.at > this.ttlMs;
    });
    if (unknown.length > 0) {
      const results = await this.check(unknown);
      unknown.forEach((path, index) => {
        this.entries.set(path, { exists: results[index] ?? false, at: time });
      });
      if (this.entries.size > 500) {
        for (const [path, entry] of this.entries)
          if (time - entry.at > this.ttlMs) this.entries.delete(path);
      }
    }
    return paths.map((path) => this.entries.get(path)?.exists ?? false);
  }
}
