/**
 * The one fuzzy matcher of the app: quick open (⌘P, up to 50 000 paths per keystroke) and the
 * command palette (⇧⌘P, localised command titles) both rank with it.
 *
 * The query (spaces ignored) must appear as a subsequence of the target, case- and
 * diacritics-insensitively ("zob" finds "Zobrazit…", "cestina" finds "Čeština"). A few linear
 * placements are scored and the best one wins: word starts first (forward), the tightest window
 * (backward scan, fzf style), and both again restricted to the file name of a path. Word starts,
 * consecutive runs, the file name and exact case score higher; long targets slightly lower.
 */

export interface FuzzyMatch {
  readonly score: number;
  /** Indices of matched characters in the target (ascending), for highlighting. */
  readonly positions: readonly number[];
}

/** Lowercase without diacritics, exactly one output character per input UTF-16 unit. */
export function fold(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    const base = char.normalize('NFD').charAt(0);
    out += (base.length === 1 ? base : char).toLowerCase().charAt(0) || char;
  }
  return out;
}

const isSeparator = (char: string): boolean => /[\s\-_./:›(]/.test(char);

function isBoundary(target: string, index: number): boolean {
  if (index === 0) return true;
  const previous = target.charAt(index - 1);
  if (isSeparator(previous)) return true;
  const current = target.charAt(index);
  // camelCase: lower → upper.
  return previous !== previous.toUpperCase() && current !== current.toLowerCase();
}

/** Forward: each character right after the previous match, else at the next word start. */
function forwardPlacement(
  query: string,
  target: string,
  folded: string,
  from: number,
): number[] | null {
  const positions: number[] = [];
  let at = from;
  let previous = -2;
  for (const char of query) {
    let found = -1;
    if (folded.charAt(at) === char && at === previous + 1) found = at;
    else {
      for (let i = at; i < folded.length; i += 1) {
        if (folded.charAt(i) !== char) continue;
        if (found === -1) found = i;
        if (isBoundary(target, i)) {
          found = i;
          break;
        }
      }
    }
    if (found === -1) return null;
    positions.push(found);
    previous = found;
    at = found + 1;
  }
  return positions;
}

/** Tightest window: forward scan to the end of the first full match, then backward. */
function tightPlacement(query: string, folded: string, from: number): number[] | null {
  let qi = 0;
  let end = -1;
  for (let i = from; i < folded.length && qi < query.length; i += 1) {
    if (folded.charAt(i) === query.charAt(qi)) {
      qi += 1;
      end = i;
    }
  }
  if (qi < query.length) return null;
  const positions = new Array<number>(query.length);
  qi = query.length - 1;
  for (let i = end; i >= from && qi >= 0; i -= 1) {
    if (folded.charAt(i) === query.charAt(qi)) {
      positions[qi] = i;
      qi -= 1;
    }
  }
  return positions;
}

function score(
  rawQuery: string,
  target: string,
  positions: readonly number[],
  nameStart: number,
  path: boolean,
): number {
  let total = 0;
  let previous = -2;
  for (let i = 0; i < positions.length; i += 1) {
    const position = positions[i] ?? 0;
    total += 1;
    if (isBoundary(target, position)) total += i === 0 ? 10 : 7;
    if (position === previous + 1) total += 5;
    else if (previous >= 0) total -= Math.min(3, (position - previous - 1) * 0.15);
    if (target.charAt(position) === rawQuery.charAt(i)) total += 0.5;
    previous = position;
  }
  if (path) {
    // Paths: matches in the file name count most, best right at its start.
    if ((positions[0] ?? 0) >= nameStart) {
      total += 12;
      if (positions[0] === nameStart) total += 8;
    }
  } else if (positions[0] === 0) total += 3; // Labels: a prefix match reads as the closest.
  return total - target.length * 0.02;
}

/**
 * `folded` may be passed pre-computed (`fold(target)`) when the same targets are matched on
 * every keystroke.
 */
export function fuzzyMatch(
  query: string,
  target: string,
  folded: string = fold(target),
  /** The target is a file path (also when it has no folder part): its file name counts most. */
  path = target.includes('/'),
): FuzzyMatch | null {
  const raw = query.replace(/\s+/g, '');
  if (raw === '') return { score: 0, positions: [] };
  const q = fold(raw);
  if (folded.length !== target.length) return null;
  const nameStart = target.lastIndexOf('/') + 1;
  const candidates = [
    forwardPlacement(q, target, folded, 0),
    tightPlacement(q, folded, 0),
    ...(nameStart > 0
      ? [forwardPlacement(q, target, folded, nameStart), tightPlacement(q, folded, nameStart)]
      : []),
  ];
  let best: FuzzyMatch | null = null;
  for (const positions of candidates) {
    if (!positions) continue;
    const value = score(raw, target, positions, nameStart, path);
    if (!best || value > best.score) best = { score: value, positions };
  }
  return best;
}

export interface Ranked<T> {
  readonly item: T;
  readonly match: FuzzyMatch;
}

/** Items whose label (or any keyword) matches, best first; stable for equal scores. */
export function rank<T>(
  items: readonly T[],
  query: string,
  label: (item: T) => string,
  keywords: (item: T) => readonly string[] = () => [],
): Ranked<T>[] {
  const ranked: (Ranked<T> & { readonly order: number })[] = [];
  items.forEach((item, order) => {
    const direct = fuzzyMatch(query, label(item));
    let match = direct;
    for (const keyword of keywords(item)) {
      const other = fuzzyMatch(query, keyword);
      // Keyword hits rank a bit lower and highlight nothing in the label.
      if (other && (!match || other.score - 2 > match.score))
        match = { score: other.score - 2, positions: direct?.positions ?? [] };
    }
    if (match) ranked.push({ item, match, order });
  });
  return ranked
    .sort((a, b) => b.match.score - a.match.score || a.order - b.order)
    .map(({ item, match }) => ({ item, match }));
}

/** Splits a label into matched / unmatched runs for highlighting. */
export function highlightRuns(
  text: string,
  positions: readonly number[],
): { text: string; match: boolean }[] {
  const runs: { text: string; match: boolean }[] = [];
  const set = new Set(positions);
  let current = '';
  let currentMatch = false;
  for (let i = 0; i < text.length; i += 1) {
    const match = set.has(i);
    if (i > 0 && match !== currentMatch) {
      runs.push({ text: current, match: currentMatch });
      current = '';
    }
    current += text.charAt(i);
    currentMatch = match;
  }
  if (current !== '') runs.push({ text: current, match: currentMatch });
  return runs;
}
