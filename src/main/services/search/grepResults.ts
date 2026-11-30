/**
 * Turns the line matches of the remote `grep` fallback (`remoteSearch`) into the result shape of
 * the search item: grouped by file, with match ranges recomputed here because grep reports
 * lines only. Ranges are best effort for regular expressions (JavaScript and POSIX ERE syntax
 * differ in corner cases); a line whose matches cannot be located is still listed, unhighlighted.
 */
import type { SearchFileResult, SearchLine, SearchQuery } from '@shared/ipc/services/search';
import type { RemoteMatch } from '../ssh/remoteTools';

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A glob as a regular expression source: `**` crosses folders, `*`/`?` do not; `[..]`, `{a,b}`. */
function globSource(glob: string): string {
  let out = '';
  let braces = 0;
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob.charAt(index);
    if (char === '*' && glob.charAt(index + 1) === '*') {
      const slash = glob.charAt(index + 2) === '/';
      out += slash ? '(?:.*/)?' : '.*';
      index += slash ? 2 : 1;
    } else if (char === '*') out += '[^/]*';
    else if (char === '?') out += '[^/]';
    else if (char === '{') {
      braces += 1;
      out += '(?:';
    } else if (char === '}' && braces > 0) {
      braces -= 1;
      out += ')';
    } else if (char === ',' && braces > 0) out += '|';
    else if (char === '[') {
      const end = glob.indexOf(']', index + 2);
      if (end < 0) out += '\\[';
      else {
        const body = glob.slice(index + 1, end);
        out += `[${body.startsWith('!') ? `^${body.slice(1)}` : body}]`;
        index = end;
      }
    } else out += escapeRegExp(char);
  }
  return out;
}

/**
 * The include/exclude globs of the search item (`splitGlobs` form) as a filter on paths relative
 * to the root, for the grep fallback that cannot apply them itself. Like ripgrep's (gitignore
 * style) globs: one with a "/" is matched against the whole path, one without against each path
 * component — so an excluded folder name excludes everything below it.
 */
export function globFilter(
  include: readonly string[],
  exclude: readonly string[],
): ((relative: string) => boolean) | undefined {
  if (include.length === 0 && exclude.length === 0) return undefined;
  const compile = (glob: string): ((relative: string) => boolean) => {
    const anchored = glob.replace(/^\/+/, '').replace(/\/+$/, '');
    try {
      const pattern = new RegExp(`^${globSource(anchored)}$`);
      return anchored.includes('/')
        ? (relative) => pattern.test(relative)
        : (relative) => relative.split('/').some((part) => pattern.test(part));
    } catch {
      return () => false;
    }
  };
  const wanted = include.map(compile);
  const unwanted = exclude.map(compile);
  return (relative) =>
    (wanted.length === 0 || wanted.some((test) => test(relative))) &&
    !unwanted.some((test) => test(relative));
}

function matcher(query: Pick<SearchQuery, 'text' | 'caseSensitive' | 'wholeWord' | 'regex'>) {
  const source = query.regex ? query.text : escapeRegExp(query.text);
  const bounded = query.wholeWord ? `\\b(?:${source})\\b` : source;
  try {
    return new RegExp(bounded, query.caseSensitive ? 'gu' : 'giu');
  } catch {
    return null;
  }
}

export function matchRanges(
  text: string,
  query: Pick<SearchQuery, 'text' | 'caseSensitive' | 'wholeWord' | 'regex'>,
): [number, number][] {
  const pattern = matcher(query);
  if (!pattern) return [];
  const ranges: [number, number][] = [];
  for (const match of text.matchAll(pattern)) {
    if (match[0] === '') continue;
    ranges.push([match.index, match.index + match[0].length]);
    if (ranges.length >= 100) break;
  }
  return ranges;
}

export function grepResults(
  root: string,
  matches: readonly RemoteMatch[],
  query: Pick<SearchQuery, 'text' | 'caseSensitive' | 'wholeWord' | 'regex'>,
): SearchFileResult[] {
  const byFile = new Map<string, SearchLine[]>();
  const prefix = root === '/' ? '' : root;
  for (const match of matches) {
    const path = match.path.startsWith('/') ? match.path : `${prefix}/${match.path}`;
    const ranges = matchRanges(match.text, query);
    const lines = byFile.get(path) ?? [];
    lines.push({
      line: match.line,
      column: (ranges[0]?.[0] ?? 0) + 1,
      text: match.text,
      ranges,
    });
    byFile.set(path, lines);
  }
  return [...byFile].map(([path, lines]) => ({ path, lines }));
}
