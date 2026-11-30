import { describe, expect, it } from 'vitest';
import { fold, fuzzyMatch, rank } from '../../../src/renderer/components/palette/fuzzy';

describe('fuzzy matching (command palette)', () => {
  it('folds case and diacritics one character per character', () => {
    expect(fold('Čeština Žluťoučký')).toBe('cestina zlutoucky');
    expect(fold('ABC')).toHaveLength(3);
  });

  it('matches subsequences and reports positions', () => {
    expect(fuzzyMatch('spr', 'Split Right')?.positions).toEqual([0, 1, 6]);
    expect(fuzzyMatch('xyz', 'Split Right')).toBeNull();
    expect(fuzzyMatch('', 'anything')).toEqual({ score: 0, positions: [] });
    expect(fuzzyMatch('zob', 'Zobrazit agenty')).not.toBeNull();
    expect(fuzzyMatch('cestina', 'Čeština')?.positions).toHaveLength(7);
  });

  it('ranks word starts and prefixes above scattered matches', () => {
    const items = ['Show Previous Tab', 'Split Right', 'Split Down', 'Toggle Status Bar'];
    const ranked = rank(items, 'spl', (item) => item).map((r) => r.item);
    expect(ranked.slice(0, 2).sort()).toEqual(['Split Down', 'Split Right']);
    expect(rank(items, 'sb', (item) => item)[0]?.item).toBe('Toggle Status Bar');
  });

  it('matches keywords (command ids) with a lower score', () => {
    const items = [
      { label: 'Zoom Pane', id: 'pane.toggleZoom' },
      { label: 'Pane Zoom', id: 'x' },
    ];
    const ranked = rank(
      items,
      'toggleZoom',
      (item) => item.label,
      (item) => [item.id],
    );
    expect(ranked.map((r) => r.item.id)).toEqual(['pane.toggleZoom']);
  });
});
