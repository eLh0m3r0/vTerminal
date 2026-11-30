/**
 * ripgrep invocation: where the bundled binary lives and how a query becomes argv. Arguments are
 * always an array (never a shell string); the pattern is passed with `--regexp` so a query
 * starting with "-" is never read as an option.
 */
import { sep } from 'node:path';
import { rgPath } from '@vscode/ripgrep';
import { WORK_IN_PROGRESS_GLOBS } from '@shared/explorer/paths';
import type { SearchQuery } from '@shared/ipc/services/search';

/**
 * The bundled rg. Inside the packaged app the module path points into app.asar, which cannot
 * be executed; electron-builder unpacks the binary next to it (asarUnpack).
 */
export function bundledRgPath(path: string = rgPath): string {
  return path.replace(`${sep}app.asar${sep}`, `${sep}app.asar.unpacked${sep}`);
}

/** Matches per file before ripgrep moves on (keeps one huge file from hiding all others). */
export const MAX_MATCHES_PER_FILE = 1000;

const GLOB_CHARS = /[*?[\]{}]/;

/**
 * Comma-separated globs as the user typed them. A plain name ("src", "README.md") matches that
 * file or folder anywhere; a "/" anchors to the workspace root, as in .gitignore.
 */
export function splitGlobs(input: string): string[] {
  const globs: string[] = [];
  // Split on commas outside of {a,b} alternations.
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of input) {
    if (char === '{') depth++;
    else if (char === '}') depth = Math.max(0, depth - 1);
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else current += char;
  }
  parts.push(current);
  for (const raw of parts) {
    const glob = raw.trim();
    if (glob === '') continue;
    globs.push(glob);
    if (!GLOB_CHARS.test(glob)) globs.push(`${glob.replace(/\/+$/, '')}/**`);
  }
  return globs;
}

// --no-require-git: .gitignore files count even outside a git repository (what users expect).
const COMMON = ['--no-config', '--hidden', '--no-require-git', '--glob', '!.git'];

export function searchArgs(query: SearchQuery): string[] {
  const args = [
    '--json',
    ...COMMON,
    '--max-count',
    String(MAX_MATCHES_PER_FILE),
    '--max-filesize',
    '50M',
    query.caseSensitive ? '--case-sensitive' : '--ignore-case',
  ];
  if (query.wholeWord) args.push('--word-regexp');
  if (!query.regex) args.push('--fixed-strings');
  if (!query.useIgnoreFiles) args.push('--no-ignore');
  for (const glob of splitGlobs(query.include)) args.push('--glob', glob);
  for (const glob of splitGlobs(query.exclude)) args.push('--glob', `!${glob}`);
  // Last, so no include glob of the user brings them back (later globs win in ripgrep).
  for (const glob of WORK_IN_PROGRESS_GLOBS) args.push('--glob', glob);
  args.push('--regexp', query.text, '--', '.');
  return args;
}

export function fileListArgs(): string[] {
  return [
    '--files',
    ...COMMON,
    ...WORK_IN_PROGRESS_GLOBS.flatMap((glob) => ['--glob', glob]),
    '--',
    '.',
  ];
}

/** rg prints paths relative to its cwd as "./a/b" when searching "."; returns "a/b". */
export function stripDotSlash(path: string): string {
  return path.startsWith('./') ? path.slice(2) : path;
}
