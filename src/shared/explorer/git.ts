/**
 * `git status --porcelain=v2 --branch -z` parsing and decoration lookup.
 *
 * Records are NUL-terminated; rename/copy records ("2 …") carry their original path in the next
 * field. Paths are relative to the repository top level. Untracked and ignored directories are
 * reported once with a trailing slash (`--untracked-files=normal`, `--ignored=traditional`).
 */
import type { GitCode, GitSnapshot } from './types';
import { ancestors, isInside, join } from './paths';

export interface PorcelainStatus {
  readonly branch: string | null;
  readonly detached: boolean;
  readonly oid: string | null;
  /** Repository-relative path → code. */
  readonly changes: ReadonlyMap<string, GitCode>;
  /** Repository-relative ignored paths; directories end with "/". */
  readonly ignored: readonly string[];
}

const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU']);

function codeFor(xy: string): GitCode {
  if (CONFLICT_CODES.has(xy)) return 'conflicted';
  const [x = '.', y = '.'] = xy;
  if (x === 'R' || x === 'C') return 'renamed';
  if (x === 'A') return 'added';
  if (x === 'D' || y === 'D') return 'deleted';
  return 'modified';
}

/** The path is the last field; the field count before it is fixed per record type. */
function fieldsAfter(record: string, count: number): string {
  let index = 0;
  for (let i = 0; i < count; i += 1) {
    index = record.indexOf(' ', index) + 1;
    if (index === 0) return '';
  }
  return record.slice(index);
}

export function parsePorcelainV2(output: string): PorcelainStatus {
  const records = output.split('\0');
  let branch: string | null = null;
  let oid: string | null = null;
  let detached = false;
  const changes = new Map<string, GitCode>();
  const ignored: string[] = [];
  for (let i = 0; i < records.length; i += 1) {
    const record = records[i] as string;
    if (record === '') continue;
    switch (record.charAt(0)) {
      case '#': {
        if (record.startsWith('# branch.head ')) {
          const head = record.slice('# branch.head '.length);
          detached = head === '(detached)';
          branch = detached ? null : head;
        } else if (record.startsWith('# branch.oid ')) {
          const value = record.slice('# branch.oid '.length);
          oid = value === '(initial)' ? null : value;
        }
        break;
      }
      case '1': {
        // 1 XY sub mH mI mW hH hI path
        changes.set(fieldsAfter(record, 8), codeFor(record.slice(2, 4)));
        break;
      }
      case '2': {
        // 2 XY sub mH mI mW hH hI Xscore path NUL origPath
        changes.set(fieldsAfter(record, 9), codeFor(record.slice(2, 4)));
        i += 1; // skip the original path
        break;
      }
      case 'u': {
        // u XY sub m1 m2 m3 mW h1 h2 h3 path
        changes.set(fieldsAfter(record, 10), 'conflicted');
        break;
      }
      case '?':
        changes.set(record.slice(2), 'untracked');
        break;
      case '!':
        ignored.push(record.slice(2));
        break;
      default:
        break;
    }
  }
  if (detached && oid) branch = oid.slice(0, 7);
  return { branch, detached, oid, changes, ignored };
}

const MAX_CHANGES = 50_000;

/**
 * Maps repository-relative status onto the workspace's logical paths. `repoRoot` and `realRoot`
 * are real paths; `logicalRoot` is the workspace root as the user opened it (may be a link).
 * Entries outside the workspace are dropped.
 */
export function toSnapshot(
  status: PorcelainStatus,
  repoRoot: string,
  realRoot: string,
  logicalRoot: string,
): GitSnapshot {
  const map = (relative: string): string | null => {
    const absolute = join(repoRoot, relative.replace(/\/$/, ''));
    if (absolute === realRoot) return logicalRoot;
    if (!isInside(absolute, realRoot)) return null;
    return join(logicalRoot, absolute.slice(realRoot === '/' ? 1 : realRoot.length + 1));
  };
  const changes: Record<string, GitCode> = {};
  const folders: string[] = [];
  let count = 0;
  let truncated = false;
  for (const [relative, code] of status.changes) {
    const path = map(relative);
    if (path === null) continue;
    if (relative.endsWith('/')) folders.push(path);
    if (count >= MAX_CHANGES) {
      truncated = true;
      break;
    }
    count += 1;
    changes[path] = code;
  }
  const ignored = status.ignored.flatMap((relative) => {
    const path = map(relative);
    if (path !== null && relative.endsWith('/')) folders.push(path);
    return path === null ? [] : [path];
  });
  return {
    repo: true,
    branch: status.branch,
    detached: status.detached,
    dirty: status.changes.size > 0,
    changes,
    ignored: ignored.slice(0, MAX_CHANGES),
    folders: folders.slice(0, MAX_CHANGES),
    truncated: truncated || ignored.length > MAX_CHANGES,
  };
}

export const EMPTY_GIT: GitSnapshot = {
  repo: false,
  branch: null,
  detached: false,
  dirty: false,
  changes: {},
  ignored: [],
  folders: [],
  truncated: false,
};

/** Display priority when a folder contains several kinds of changes. */
const PRIORITY: Readonly<Record<GitCode, number>> = {
  conflicted: 6,
  deleted: 5,
  modified: 4,
  renamed: 3,
  added: 2,
  untracked: 1,
};

export interface GitDecorations {
  /** Status of an entry itself (files, or folders reported as a whole). */
  readonly own: ReadonlyMap<string, GitCode>;
  /** Strongest status found below a folder. */
  readonly nested: ReadonlyMap<string, GitCode>;
  readonly ignored: ReadonlySet<string>;
  /** Reported folders (null: a snapshot without that information — every reported path counts). */
  readonly folders: ReadonlySet<string> | null;
}

/** Precomputes per-path decorations; O(changes × depth), done once per git refresh. */
export function buildDecorations(snapshot: GitSnapshot, root: string): GitDecorations {
  const own = new Map<string, GitCode>();
  const nested = new Map<string, GitCode>();
  for (const [path, code] of Object.entries(snapshot.changes)) {
    own.set(path, code);
    for (const ancestor of ancestors(path)) {
      if (ancestor !== root && !isInside(ancestor, root)) continue;
      const current = nested.get(ancestor);
      if (!current || PRIORITY[code] > PRIORITY[current]) nested.set(ancestor, code);
    }
  }
  return {
    own,
    nested,
    ignored: new Set(snapshot.ignored),
    folders: snapshot.folders ? new Set(snapshot.folders) : null,
  };
}

export interface EntryDecoration {
  readonly code: GitCode | null;
  /** The status comes from changes inside a folder (shown as a dot, not a letter). */
  readonly nested: boolean;
  readonly ignored: boolean;
}

/** Decoration of one path, inheriting "ignored" / "untracked" from reported ancestor folders. */
export function decorationFor(decorations: GitDecorations, path: string): EntryDecoration {
  let ignored = decorations.ignored.has(path);
  let code = decorations.own.get(path) ?? null;
  const { folders } = decorations;
  if (!ignored || code === null) {
    for (const ancestor of ancestors(path)) {
      // Only a folder stands for its contents (not a symlink git listed as a single entry).
      if (folders !== null && !folders.has(ancestor)) continue;
      if (!ignored && decorations.ignored.has(ancestor)) ignored = true;
      if (code === null && decorations.own.get(ancestor) === 'untracked') code = 'untracked';
    }
  }
  if (code !== null) return { code, nested: false, ignored };
  const nested = decorations.nested.get(path) ?? null;
  return { code: nested, nested: nested !== null, ignored };
}

export const GIT_LETTERS: Readonly<Record<GitCode, string>> = {
  modified: 'M',
  added: 'A',
  untracked: 'U',
  deleted: 'D',
  conflicted: '!',
  renamed: 'R',
};
