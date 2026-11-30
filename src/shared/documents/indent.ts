/**
 * Indentation detection for the editor: tabs vs spaces and the indent width, from the leading
 * whitespace of the first lines. Returns null when the text carries no usable evidence (the
 * editor then uses the configured defaults).
 */
export interface Indentation {
  readonly useTabs: boolean;
  /** Spaces per indent level (for tabs: the configured tab width is used instead). */
  readonly size: number;
}

const MAX_LINES = 2000;
const CANDIDATE_SIZES = [2, 4, 8, 3, 6] as const;

export function detectIndentation(text: string): Indentation | null {
  let tabLines = 0;
  let spaceLines = 0;
  /** How often each indent increase (in spaces) occurs between consecutive indented lines. */
  const deltas = new Map<number, number>();
  let previous = 0;
  let lineStart = 0;
  for (let count = 0; count < MAX_LINES && lineStart <= text.length; count++) {
    let lineEnd = text.indexOf('\n', lineStart);
    if (lineEnd < 0) lineEnd = text.length;
    const line = text.slice(lineStart, lineEnd);
    lineStart = lineEnd + 1;
    if (line.trim() === '') continue;
    if (line.startsWith('\t')) {
      tabLines++;
      previous = 0;
      continue;
    }
    let spaces = 0;
    while (spaces < line.length && line.charCodeAt(spaces) === 32) spaces++;
    // A single space before "*" continues a block comment, it is not indentation.
    if (spaces > 0 && line[spaces] === '*' && spaces % 2 === 1) continue;
    if (spaces > 0) spaceLines++;
    const delta = spaces - previous;
    if (delta > 0) deltas.set(delta, (deltas.get(delta) ?? 0) + 1);
    previous = spaces;
  }
  if (tabLines === 0 && spaceLines === 0) return null;
  if (tabLines > spaceLines) return { useTabs: true, size: 4 };
  // The most frequent indent step wins (ties: the smaller step); odd steps like 1 or 5 are
  // alignment, not indentation.
  let best: number | null = null;
  let bestCount = 0;
  for (const size of CANDIDATE_SIZES) {
    const count = deltas.get(size) ?? 0;
    if (count > bestCount || (count === bestCount && count > 0 && best !== null && size < best)) {
      best = size;
      bestCount = count;
    }
  }
  return best === null ? null : { useTabs: false, size: best };
}
