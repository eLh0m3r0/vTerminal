/**
 * POSIX path helpers shared by main and renderer (the sandboxed renderer has no `node:path`).
 * All functions take absolute, normalised paths (no trailing slash except for "/").
 */

/**
 * Hidden siblings of work in progress (main's `tempSibling`: `.<name>.<8 hex>.vterm-tmp` for an
 * entry being written). Never shown in the explorer, search results or quick open.
 */
const WORK_IN_PROGRESS = /^\..*\.[0-9a-f]{8}\.vterm-tmp$/;

/**
 * The backup a Replace moves the original to while it swaps the new item in
 * (`.<name>.<8 hex>.vterm-old`). It holds the user's original, so it is never hidden: should
 * one be left over, the user can see it (a dot name, like any hidden file).
 */
const REPLACE_BACKUP = /^\..*\.[0-9a-f]{8}\.vterm-old$/;

export function isWorkInProgressName(name: string): boolean {
  return WORK_IN_PROGRESS.test(name);
}

export function isReplaceBackupName(name: string): boolean {
  return REPLACE_BACKUP.test(name);
}

/** True when any segment of `path` (absolute or relative) is a work-in-progress sibling. */
export function isWorkInProgressPath(path: string): boolean {
  return path.includes('.vterm-tmp') && path.split('/').some(isWorkInProgressName);
}

/** Globs (ripgrep) that leave work-in-progress siblings out of searches and file lists. */
export const WORK_IN_PROGRESS_GLOBS: readonly string[] = ['!*.vterm-tmp'];

/**
 * Lexically normalised absolute path: empty and "." segments dropped, ".." resolved (never above
 * "/"). For paths typed or printed by people and programs (a terminal's cwd, a remote folder);
 * symlinks are not consulted, as in a shell's logical `cd`.
 */
export function normalizePath(path: string): string {
  const parts: string[] = [];
  for (const part of path.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return `/${parts.join('/')}`;
}

export function dirname(path: string): string {
  const index = path.lastIndexOf('/');
  if (index <= 0) return '/';
  return path.slice(0, index);
}

export function basename(path: string): string {
  if (path === '/') return '/';
  return path.slice(path.lastIndexOf('/') + 1);
}

export function join(directory: string, name: string): string {
  return directory === '/' ? `/${name}` : `${directory}/${name}`;
}

/** True when `path` lies strictly below `ancestor`. */
export function isInside(path: string, ancestor: string): boolean {
  if (ancestor === '/') return path !== '/' && path.startsWith('/');
  return path.startsWith(`${ancestor}/`);
}

export function isSameOrInside(path: string, ancestor: string): boolean {
  return path === ancestor || isInside(path, ancestor);
}

/** `path` relative to `base` ("" for the base itself); null when it is not inside. */
export function relativeTo(path: string, base: string): string | null {
  if (path === base) return '';
  if (!isInside(path, base)) return null;
  return path.slice(base === '/' ? 1 : base.length + 1);
}

/** Replaces the `from` prefix of `path` with `to` (for paths at or below `from`). */
export function rebase(path: string, from: string, to: string): string {
  if (path === from) return to;
  return join(to, path.slice(from === '/' ? 1 : from.length + 1));
}

/** Ancestors from the root down to the parent, e.g. "/a/b/c" → ["/", "/a", "/a/b"]. */
export function ancestors(path: string): string[] {
  const result: string[] = [];
  let current = path;
  while (current !== '/') {
    current = dirname(current);
    result.unshift(current);
  }
  return result;
}

/**
 * Splits a file name into stem and extension the way Finder does for copies: the extension is
 * the last dot-suffix, except for dot-files (".env") and names ending in a dot.
 */
export function splitExtension(name: string): { stem: string; extension: string } {
  const index = name.lastIndexOf('.');
  if (index <= 0 || index === name.length - 1) return { stem: name, extension: '' };
  return { stem: name.slice(0, index), extension: name.slice(index) };
}

/** Removes paths that lie inside another path of the list (moving a folder moves its contents). */
export function outermost(paths: readonly string[]): string[] {
  const unique = [...new Set(paths)].sort();
  const result: string[] = [];
  for (const path of unique) {
    if (!result.some((kept) => isInside(path, kept))) result.push(path);
  }
  return result;
}

const MAX_NAME_BYTES = 255;

export type NameProblem = 'empty' | 'slash' | 'dots' | 'tooLong' | 'control';

/** Validates a single file name (no directories). Returns the problem or null when valid. */
export function nameProblem(name: string): NameProblem | null {
  if (name.trim() === '') return 'empty';
  if (name.includes('/')) return 'slash';
  if (name === '.' || name === '..') return 'dots';
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is rejected
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'control';
  if (new TextEncoder().encode(name).length > MAX_NAME_BYTES) return 'tooLong';
  return null;
}
