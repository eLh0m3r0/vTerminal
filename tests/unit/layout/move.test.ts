import { describe, expect, it } from 'vitest';
import { allItems, movePane, moveItem, validateLayout, type LayoutNode } from '@shared/layout';
import { col, ids, pane, row, shape, sizesOf } from './helpers';

function valid(node: LayoutNode): LayoutNode {
  expect(validateLayout(node)).toEqual([]);
  return node;
}

describe('moveItem', () => {
  const tree = row('r', [pane('a', ['a1', 'a2', 'a3']), pane('b', ['b1'])]);

  it('moves into another stack (centre) and activates it', () => {
    expect(shape(valid(moveItem(tree, 'a2', { paneId: 'b', zone: 'center' }, ids())))).toBe(
      'R(a[*a1,a3] b[b1,*a2])',
    );
  });

  it('honours the insertion index for centre drops', () => {
    expect(shape(moveItem(tree, 'a2', { paneId: 'b', zone: 'center', index: 0 }, ids()))).toBe(
      'R(a[*a1,a3] b[*a2,b1])',
    );
  });

  it('reorders within the same pane', () => {
    expect(shape(moveItem(tree, 'a1', { paneId: 'a', zone: 'center', index: 3 }, ids()))).toBe(
      'R(a[a2,a3,*a1] b[*b1])',
    );
    expect(shape(moveItem(tree, 'a3', { paneId: 'a', zone: 'center', index: 0 }, ids()))).toBe(
      'R(a[*a3,a1,a2] b[*b1])',
    );
    expect(shape(moveItem(tree, 'a1', { paneId: 'a', zone: 'center', index: 2 }, ids()))).toBe(
      'R(a[a2,*a1,a3] b[*b1])',
    );
  });

  it('is a no-op for centre drops on the own pane without an index change', () => {
    expect(moveItem(tree, 'a2', { paneId: 'a', zone: 'center' }, ids())).toBe(tree);
    expect(moveItem(tree, 'a2', { paneId: 'a', zone: 'center', index: 1 }, ids())).toBe(tree);
    expect(moveItem(tree, 'a2', { paneId: 'a', zone: 'center', index: 2 }, ids())).toBe(tree);
  });

  it('is a no-op when dropping a lone item on its own pane, any zone', () => {
    for (const zone of ['center', 'left', 'right', 'top', 'bottom'] as const) {
      expect(moveItem(tree, 'b1', { paneId: 'b', zone }, ids())).toBe(tree);
    }
  });

  it('splits its own pane when dragging one of several items to an edge', () => {
    const result = valid(moveItem(tree, 'a2', { paneId: 'a', zone: 'bottom' }, ids()));
    expect(shape(result)).toBe('R(C(a[*a1,a3] n1[*a2]) b[*b1])');
  });

  it('splits another pane at an edge', () => {
    const result = valid(moveItem(tree, 'a1', { paneId: 'b', zone: 'right' }, ids()));
    expect(shape(result)).toBe('R(a[*a2,a3] b[*b1] n1[*a1])');
  });

  it('works when the source pane disappears', () => {
    const three = row(
      'r',
      [pane('a', ['a1']), pane('b', ['b1']), pane('c', ['c1'])],
      [0.2, 0.3, 0.5],
    );
    const centre = valid(moveItem(three, 'a1', { paneId: 'c', zone: 'center' }, ids()));
    expect(shape(centre)).toBe('R(b[*b1] c[c1,*a1])');
    const edge = valid(moveItem(three, 'a1', { paneId: 'c', zone: 'top' }, ids()));
    expect(shape(edge)).toBe('R(b[*b1] C(n1[*a1] c[*c1]))');
    const sizes = sizesOf(edge);
    expect(sizes[0]).toBeCloseTo(0.375);
    expect(sizes[1]).toBeCloseTo(0.625);
  });

  it('works when removal collapses the tree around the target', () => {
    const nested = row('r', [pane('x', ['x1']), col('c', [pane('a', ['a1']), pane('b', ['b1'])])]);
    expect(shape(valid(moveItem(nested, 'a1', { paneId: 'b', zone: 'left' }, ids())))).toBe(
      'R(x[*x1] n1[*a1] b[*b1])',
    );
  });

  it('ignores unknown items and panes', () => {
    expect(moveItem(tree, 'nope', { paneId: 'b', zone: 'center' }, ids())).toBe(tree);
    expect(moveItem(tree, 'a1', { paneId: 'nope', zone: 'center' }, ids())).toBe(tree);
  });

  it('conserves items and keeps ids unique', () => {
    const result = moveItem(tree, 'a3', { paneId: 'b', zone: 'top' }, ids());
    const itemIds = allItems(result)
      .map((i) => i.id)
      .sort();
    expect(itemIds).toEqual(['a1', 'a2', 'a3', 'b1']);
    expect(validateLayout(result)).toEqual([]);
  });
});

describe('movePane', () => {
  const tree = row('r', [pane('a', ['a1', 'a2'], 'a2'), pane('b', ['b1']), pane('c', ['c1'])]);

  it('merges items into the target on centre drop, activating the moved active item', () => {
    expect(shape(valid(movePane(tree, 'a', { paneId: 'c', zone: 'center' }, ids())))).toBe(
      'R(b[*b1] c[c1,a1,*a2])',
    );
  });

  it('re-inserts the same pane at an edge of the target', () => {
    const below = valid(movePane(tree, 'a', { paneId: 'c', zone: 'bottom' }, ids()));
    expect(shape(below)).toBe('R(b[*b1] C(c[*c1] a[a1,*a2]))');
    const after = valid(movePane(tree, 'a', { paneId: 'c', zone: 'right' }, ids()));
    expect(shape(after)).toBe('R(b[*b1] c[*c1] a[a1,*a2])');
  });

  it('is a no-op on itself or with unknown panes', () => {
    for (const zone of ['center', 'left', 'right', 'top', 'bottom'] as const) {
      expect(movePane(tree, 'a', { paneId: 'a', zone }, ids())).toBe(tree);
    }
    expect(movePane(tree, 'nope', { paneId: 'a', zone: 'center' }, ids())).toBe(tree);
    expect(movePane(tree, 'a', { paneId: 'nope', zone: 'center' }, ids())).toBe(tree);
  });

  it('works when the target is the collapsed sibling', () => {
    const two = col('c', [pane('a', ['a1']), pane('b', ['b1'])]);
    expect(shape(valid(movePane(two, 'a', { paneId: 'b', zone: 'right' }, ids())))).toBe(
      'R(b[*b1] a[*a1])',
    );
  });
});
