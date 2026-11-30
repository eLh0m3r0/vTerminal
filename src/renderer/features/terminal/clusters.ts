/**
 * Grapheme clusters that span more than one terminal cell: emoji ZWJ sequences, emoji with a
 * skin-tone modifier and flags (two regional indicators). xterm.js gives each member of such a
 * cluster its own cell(s), but its DOM renderer puts the text of neighbouring cells into one text
 * node, where the browser shapes the cluster into a single glyph that is not as wide as those
 * cells — so everything after it on the row was drawn in the wrong cells (cursor and text
 * disagreed). As a character-joiner range the cluster is drawn as one unit spaced to its cells.
 */

/** Only text containing one of these can form a multi-cell cluster (cheap test per row). */
const TRIGGER = /\u200d|[\u{1F1E6}-\u{1F1FF}]|[\u{1F3FB}-\u{1F3FF}]/u;
/** Code points that take no cell of their own (xterm.js appends them to the cell before). */
const ZERO_WIDTH = /^[\p{Mn}\p{Me}\p{Cf}\u1160-\u11ff]$/u;

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** `[start, end)` string ranges of the multi-cell clusters in `text` (a character joiner). */
export function multiCellClusters(text: string): [number, number][] {
  if (!TRIGGER.test(text)) return [];
  const ranges: [number, number][] = [];
  for (const { segment, index } of segmenter.segment(text)) {
    if (!TRIGGER.test(segment)) continue;
    let cells = 0;
    for (const char of segment) if (!ZERO_WIDTH.test(char)) cells += 1;
    if (cells > 1) ranges.push([index, index + segment.length]);
  }
  return ranges;
}
