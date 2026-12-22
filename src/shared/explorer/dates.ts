/**
 * Date groups of the explorer (like Finder's "Group By"): which header an entry stands under
 * when the tree is sorted by a date. Pure — the current time is passed in — and by local calendar
 * days, so days of 23 or 25 hours count as one.
 */

export type DateGroup =
  | { readonly kind: 'today' | 'yesterday' | 'previous7' | 'previous30' | 'none' }
  /** A month of the current year (0 = January). */
  | { readonly kind: 'month'; readonly year: number; readonly month: number }
  | { readonly kind: 'year'; readonly year: number };

/** Local midnight at the start of `time`'s day, or of the day `offset` days later (or earlier). */
export function startOfDay(time: number, offset = 0): number {
  const date = new Date(time);
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset).getTime();
}

/** Milliseconds until the next local midnight. */
export function untilNextDay(now: number): number {
  return startOfDay(now, 1) - now;
}

/** A date a host really reported (0 and below stand for "not known"). */
export function knownDate(ms: number | undefined): ms is number {
  return ms !== undefined && Number.isFinite(ms) && ms > 0;
}

/**
 * Groups for one moment (the day boundaries are computed once, then every entry is a few
 * comparisons). Dates in the future belong to Today; unknown dates to a group of their own.
 */
export function dateGrouper(now: number): (ms: number | undefined) => DateGroup {
  const today = startOfDay(now);
  const yesterday = startOfDay(now, -1);
  const previous7 = startOfDay(now, -7);
  const previous30 = startOfDay(now, -30);
  const currentYear = new Date(now).getFullYear();
  return (ms) => {
    if (!knownDate(ms)) return { kind: 'none' };
    if (ms >= today) return { kind: 'today' };
    if (ms >= yesterday) return { kind: 'yesterday' };
    if (ms >= previous7) return { kind: 'previous7' };
    if (ms >= previous30) return { kind: 'previous30' };
    const date = new Date(ms);
    const year = date.getFullYear();
    return year === currentYear
      ? { kind: 'month', year, month: date.getMonth() }
      : { kind: 'year', year };
  };
}

/** Identity of a group (row keys, comparing neighbours). */
export function dateGroupKey(group: DateGroup): string {
  if (group.kind === 'month') return `month:${group.year}-${group.month + 1}`;
  if (group.kind === 'year') return `year:${group.year}`;
  return group.kind;
}
