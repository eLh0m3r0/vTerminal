import { describe, expect, it } from 'vitest';
import { multiCellClusters } from '../../../src/renderer/features/terminal/clusters';

const joined = (text: string): string[] =>
  multiCellClusters(text).map(([start, end]) => text.slice(start, end));

describe('multiCellClusters', () => {
  it('joins emoji ZWJ sequences, skin-tone modifiers and flags', () => {
    expect(joined('zwj 👨\u200d👩\u200d👧| next')).toEqual(['👨\u200d👩\u200d👧']);
    expect(joined('a 👍🏽 b 👋🏿')).toEqual(['👍🏽', '👋🏿']);
    expect(joined('flag 🇨🇿🇩🇪|')).toEqual(['🇨🇿', '🇩🇪']);
    // A ZWJ sequence with a variation selector and a modifier inside stays one unit.
    expect(joined('x 🏳\ufe0f\u200d🌈 👩🏽\u200d💻 y')).toEqual(['🏳\ufe0f\u200d🌈', '👩🏽\u200d💻']);
  });

  it('returns string ranges of the input', () => {
    expect(multiCellClusters('漢🙂👍🏽e\u0301')).toEqual([[3, 7]]);
  });

  it('leaves single-cell clusters and plain text alone', () => {
    expect(multiCellClusters('plain ascii text')).toEqual([]);
    expect(multiCellClusters('漢字 🙂 e\u0301 ❤\ufe0f 한국어 ＡＢ')).toEqual([]);
    // A lone regional indicator, a ZWJ after a letter: one cell each.
    expect(multiCellClusters('🇨 x a\u200d')).toEqual([]);
    // A modifier extends whatever precedes it (Unicode grapheme rules), so it is drawn with it.
    expect(joined('x 🏽')).toEqual([' 🏽']);
  });
});
