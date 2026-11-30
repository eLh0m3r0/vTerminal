/** Search results as rows of a virtualised tree: one row per file, then one per matching line. */
import type { SearchFileResult, SearchLine } from '@shared/ipc/services/search';

export type ResultRow =
  | {
      readonly kind: 'file';
      readonly fileIndex: number;
      readonly path: string;
      readonly matches: number;
      readonly collapsed: boolean;
    }
  | {
      readonly kind: 'line';
      readonly fileIndex: number;
      readonly path: string;
      readonly line: SearchLine;
    };

export function matchCount(file: SearchFileResult): number {
  return file.lines.reduce((sum, line) => sum + Math.max(1, line.ranges.length), 0);
}

export function flattenResults(
  files: readonly SearchFileResult[],
  collapsed: ReadonlySet<string>,
): ResultRow[] {
  const rows: ResultRow[] = [];
  files.forEach((file, fileIndex) => {
    const isCollapsed = collapsed.has(file.path);
    rows.push({
      kind: 'file',
      fileIndex,
      path: file.path,
      matches: matchCount(file),
      collapsed: isCollapsed,
    });
    if (isCollapsed) return;
    for (const line of file.lines) rows.push({ kind: 'line', fileIndex, path: file.path, line });
  });
  return rows;
}

/** Index of the file row a row belongs to (for ← on a line row). */
export function parentRow(rows: readonly ResultRow[], index: number): number {
  for (let i = index; i >= 0; i--) if (rows[i]?.kind === 'file') return i;
  return 0;
}

/** Splits a result line into plain and highlighted parts. */
export function lineParts(line: SearchLine): { text: string; match: boolean }[] {
  const parts: { text: string; match: boolean }[] = [];
  let position = 0;
  for (const [start, end] of [...line.ranges].sort((a, b) => a[0] - b[0])) {
    if (start < position) continue;
    if (start > position) parts.push({ text: line.text.slice(position, start), match: false });
    parts.push({ text: line.text.slice(start, end), match: true });
    position = end;
  }
  if (position < line.text.length) parts.push({ text: line.text.slice(position), match: false });
  return parts;
}
