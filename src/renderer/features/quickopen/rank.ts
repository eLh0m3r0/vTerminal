/**
 * Quick-open entries and their ranking (pure). Files match on their workspace-relative path;
 * workspaces, tabs and open items on their label (SPEC §14: the palette navigates too).
 * Recently opened files come first — with an empty query in recency order, otherwise as a
 * strong score bonus.
 */
import { fuzzyMatch, type FuzzyMatch } from '../../components/palette/fuzzy';

export type QuickOpenEntry =
  | {
      readonly kind: 'file';
      readonly key: string;
      readonly path: string;
      /** Matched text: path relative to the workspace root. */
      readonly label: string;
      /** `fold(label)`, computed once. */
      readonly lower: string;
      /** Position in the recent-files list (0 = most recent), null when not recent. */
      readonly recent: number | null;
    }
  | {
      readonly kind: 'workspace' | 'tab' | 'item';
      readonly key: string;
      readonly label: string;
      readonly lower: string;
      readonly detail: string;
    };

export interface RankedEntry {
  readonly entry: QuickOpenEntry;
  readonly match: FuzzyMatch;
}

/** Upper bound of shown results (the list is virtualised; sorting is the cost). */
export const MAX_RESULTS = 500;
const RECENT_BONUS = 30;
/** Quick open is mainly for files: navigation entries yield on equal matches. */
const NAVIGATION_PENALTY = 2;
const KIND_ORDER = { file: 0, item: 1, tab: 2, workspace: 3 } as const;

function emptyQueryOrder(a: QuickOpenEntry, b: QuickOpenEntry): number {
  const recentA = a.kind === 'file' ? a.recent : null;
  const recentB = b.kind === 'file' ? b.recent : null;
  if (recentA !== null || recentB !== null) return (recentA ?? Infinity) - (recentB ?? Infinity);
  return KIND_ORDER[a.kind] - KIND_ORDER[b.kind];
}

export function rankEntries(entries: readonly QuickOpenEntry[], query: string): RankedEntry[] {
  if (query === '') {
    // Recent files, then open items, tabs and workspaces; the full file list needs a query.
    return entries
      .filter((entry) => entry.kind !== 'file' || entry.recent !== null)
      .sort(emptyQueryOrder)
      .slice(0, MAX_RESULTS)
      .map((entry) => ({ entry, match: { score: 0, positions: [] } }));
  }
  const ranked: RankedEntry[] = [];
  for (const entry of entries) {
    const match = fuzzyMatch(query, entry.label, entry.lower, entry.kind === 'file');
    if (!match) continue;
    const bonus =
      entry.kind !== 'file'
        ? -NAVIGATION_PENALTY
        : entry.recent !== null
          ? RECENT_BONUS - entry.recent * 0.4
          : 0;
    ranked.push({ entry, match: bonus === 0 ? match : { ...match, score: match.score + bonus } });
  }
  ranked.sort(
    (a, b) =>
      b.match.score - a.match.score ||
      a.entry.label.length - b.entry.label.length ||
      (a.entry.label < b.entry.label ? -1 : a.entry.label > b.entry.label ? 1 : 0),
  );
  return ranked.length > MAX_RESULTS ? ranked.slice(0, MAX_RESULTS) : ranked;
}
