import { describe, expect, it } from 'vitest';
import {
  computeRects,
  equalize,
  findParentSplit,
  focusNeighbour,
  resizeDivider,
  resizePane,
  setSplitSizes,
  validateLayout,
  type LayoutNode,
  type SplitNode,
} from '@shared/layout';
import { col, pane, row, sizesOf } from './helpers';

const third = 1 / 3;

function expectSizes(node: LayoutNode, expected: readonly number[]): void {
  expect(validateLayout(node)).toEqual([]);
  const sizes = sizesOf(node);
  expect(sizes).toHaveLength(expected.length);
  sizes.forEach((size, index) => expect(size).toBeCloseTo(expected[index] ?? Number.NaN, 9));
}

function splitSizes(root: LayoutNode, childId: string): number[] {
  const parent = findParentSplit(root, childId);
  return [...(parent?.split.sizes ?? [])];
}

describe('resizeDivider', () => {
  const two = row('r', [pane('a', ['a1']), pane('b', ['b1'])]);

  it('moves the divider by delta', () => {
    expectSizes(resizeDivider(two, 'r', 0, 0.1, 0.05), [0.6, 0.4]);
    expectSizes(resizeDivider(two, 'r', 0, -0.2, 0.05), [0.3, 0.7]);
  });

  it('clamps so both neighbours keep the minimum', () => {
    expectSizes(resizeDivider(two, 'r', 0, 0.9, 0.1), [0.9, 0.1]);
    expectSizes(resizeDivider(two, 'r', 0, -5, 0.1), [0.1, 0.9]);
  });

  it('only touches the two neighbours of the divider', () => {
    const three = row(
      'r',
      [pane('a', ['a1']), pane('b', ['b1']), pane('c', ['c1'])],
      [0.2, 0.3, 0.5],
    );
    expectSizes(resizeDivider(three, 'r', 1, 0.1, 0.05), [0.2, 0.4, 0.4]);
  });

  it('returns the same tree when nothing can move', () => {
    expect(resizeDivider(two, 'r', 0, 0, 0.05)).toBe(two);
    expect(resizeDivider(two, 'nope', 0, 0.1, 0.05)).toBe(two);
    expect(resizeDivider(two, 'r', 1, 0.1, 0.05)).toBe(two);
    expect(resizeDivider(two, 'r', -1, 0.1, 0.05)).toBe(two);
    expect(resizeDivider(two, 'r', 0, Number.NaN, 0.05)).toBe(two);
    expect(resizeDivider(two, 'r', 0, 0.1, 0.6)).toBe(two);
    const atMin = row('r', [pane('a', ['a1']), pane('b', ['b1'])], [0.9, 0.1]);
    expect(resizeDivider(atMin, 'r', 0, 0.1, 0.1)).toBe(atMin);
  });

  it('works on nested splits', () => {
    const nested = row('r', [pane('a', ['a1']), col('c', [pane('b', ['b1']), pane('d', ['d1'])])]);
    const result = resizeDivider(nested, 'c', 0, 0.25, 0.05);
    expect(splitSizes(result, 'b')).toEqual([0.75, 0.25]);
    expect(splitSizes(result, 'a')).toEqual([0.5, 0.5]);
  });
});

describe('setSplitSizes and equalize', () => {
  const three = row(
    'r',
    [pane('a', ['a1']), pane('b', ['b1']), pane('c', ['c1'])],
    [0.2, 0.3, 0.5],
  );

  it('sets and normalises sizes', () => {
    expectSizes(setSplitSizes(three, 'r', [1, 1, 2]), [0.25, 0.25, 0.5]);
  });

  it('ignores invalid or unchanged sizes', () => {
    expect(setSplitSizes(three, 'r', [0.5, 0.5])).toBe(three);
    expect(setSplitSizes(three, 'r', [0, 0.5, 0.5])).toBe(three);
    expect(setSplitSizes(three, 'r', [Number.NaN, 0.5, 0.5])).toBe(three);
    expect(setSplitSizes(three, 'nope', [1, 1, 1])).toBe(three);
    expect(setSplitSizes(three, 'r', [0.2, 0.3, 0.5])).toBe(three);
  });

  it('equalises a split', () => {
    expectSizes(equalize(three, 'r'), [third, third, third]);
    const equal = equalize(three, 'r');
    expect(equalize(equal, 'r')).toBe(equal);
    expect(equalize(three, 'nope')).toBe(three);
  });
});

describe('resizePane (keyboard)', () => {
  const three = row('r', [pane('a', ['a1']), pane('b', ['b1']), pane('c', ['c1'])]);

  it('grows the pane by moving the divider on the arrow side', () => {
    expectSizes(resizePane(three, 'b', 'right', 0.1, 0.05), [third, third + 0.1, third - 0.1]);
    expectSizes(resizePane(three, 'b', 'left', 0.1, 0.05), [third - 0.1, third + 0.1, third]);
  });

  it('at an outer edge moves the opposite divider (the pane shrinks)', () => {
    expectSizes(resizePane(three, 'c', 'right', 0.1, 0.05), [third, third + 0.1, third - 0.1]);
    expectSizes(resizePane(three, 'a', 'left', 0.1, 0.05), [third - 0.1, third + 0.1, third]);
  });

  it('uses splits of the matching orientation', () => {
    const nested = row('r', [pane('a', ['a1']), col('c', [pane('b', ['b1']), pane('d', ['d1'])])]);
    const down = resizePane(nested, 'b', 'down', 0.1, 0.05);
    expect(splitSizes(down, 'b')).toEqual([0.6, 0.4]);
    const up = resizePane(nested, 'b', 'up', 0.1, 0.05);
    expect(splitSizes(up, 'b')).toEqual([0.4, 0.6]);
    const right = resizePane(nested, 'd', 'right', 0.1, 0.05);
    expect(splitSizes(right, 'a')).toEqual([0.6, 0.4]);
  });

  it('prefers the nearest ancestor that has a divider on the arrow side', () => {
    const tree = row('r', [
      col('c', [row('i', [pane('a', ['a1']), pane('b', ['b1'])]), pane('x', ['x1'])]),
      pane('d', ['d1']),
    ]);
    const result = resizePane(tree, 'b', 'right', 0.1, 0.05);
    expect(splitSizes(result, 'c')).toEqual([0.6, 0.4]);
    expect(splitSizes(result, 'a')).toEqual([0.5, 0.5]);
  });

  it('returns the same tree when nothing can move', () => {
    const single = pane('a', ['a1']);
    expect(resizePane(single, 'a', 'right', 0.1, 0.05)).toBe(single);
    expect(resizePane(three, 'nope', 'right', 0.1, 0.05)).toBe(three);
    expect(resizePane(three, 'a', 'up', 0.1, 0.05)).toBe(three);
    const atMin = row('r', [pane('a', ['a1']), pane('b', ['b1'])], [0.95, 0.05]);
    expect(resizePane(atMin, 'a', 'right', 0.1, 0.05)).toBe(atMin);
  });
});

describe('computeRects', () => {
  it('tiles the bounds according to sizes', () => {
    const tree = row(
      'r',
      [pane('a', ['a1']), col('c', [pane('b', ['b1']), pane('d', ['d1'])], [0.25, 0.75])],
      [0.4, 0.6],
    );
    const rects = computeRects(tree);
    expect(rects.get('a')).toEqual({ x: 0, y: 0, width: 0.4, height: 1 });
    expect(rects.get('b')).toEqual({ x: 0.4, y: 0, width: 0.6, height: 0.25 });
    expect(rects.get('d')?.y).toBeCloseTo(0.25);
    expect(rects.get('d')?.height).toBeCloseTo(0.75);
    const last = rects.get('d');
    expect((last?.x ?? 0) + (last?.width ?? 0)).toBe(1);
    expect((last?.y ?? 0) + (last?.height ?? 0)).toBe(1);
  });

  it('honours custom bounds', () => {
    const tree = row('r', [pane('a', ['a1']), pane('b', ['b1'])]);
    const rects = computeRects(tree, { x: 10, y: 20, width: 200, height: 100 });
    expect(rects.get('b')).toEqual({ x: 110, y: 20, width: 100, height: 100 });
  });
});

describe('focusNeighbour', () => {
  it('moves between adjacent panes and stops at edges', () => {
    const tree = row('r', [pane('a', ['a1']), pane('b', ['b1']), pane('c', ['c1'])]);
    expect(focusNeighbour(tree, 'a', 'right')).toBe('b');
    expect(focusNeighbour(tree, 'b', 'right')).toBe('c');
    expect(focusNeighbour(tree, 'c', 'right')).toBeNull();
    expect(focusNeighbour(tree, 'b', 'left')).toBe('a');
    expect(focusNeighbour(tree, 'a', 'up')).toBeNull();
    expect(focusNeighbour(tree, 'a', 'down')).toBeNull();
    expect(focusNeighbour(tree, 'nope', 'right')).toBeNull();
    expect(focusNeighbour(pane('a', ['a1']), 'a', 'left')).toBeNull();
  });

  it('breaks exact ties by document order', () => {
    const tree = row('r', [pane('a', ['a1']), col('c', [pane('b', ['b1']), pane('d', ['d1'])])]);
    expect(focusNeighbour(tree, 'a', 'right')).toBe('b');
    expect(focusNeighbour(tree, 'b', 'left')).toBe('a');
    expect(focusNeighbour(tree, 'd', 'left')).toBe('a');
    expect(focusNeighbour(tree, 'b', 'down')).toBe('d');
    expect(focusNeighbour(tree, 'd', 'up')).toBe('b');
  });

  it('prefers the larger overlap in an L-shaped layout', () => {
    const lShape = col('c', [
      row('r', [pane('a', ['a1']), pane('b', ['b1'])], [0.3, 0.7]),
      pane('x', ['x1']),
    ]);
    expect(focusNeighbour(lShape, 'x', 'up')).toBe('b');
    expect(focusNeighbour(lShape, 'a', 'down')).toBe('x');
    expect(focusNeighbour(lShape, 'b', 'down')).toBe('x');
  });

  it('navigates an irregular grid by overlap', () => {
    const grid = row('r', [
      col('l', [pane('a', ['a1']), pane('b', ['b1'])], [0.5, 0.5]),
      col('m', [pane('c', ['c1']), pane('d', ['d1'])], [0.3, 0.7]),
    ]);
    expect(focusNeighbour(grid, 'a', 'right')).toBe('c');
    expect(focusNeighbour(grid, 'b', 'right')).toBe('d');
    expect(focusNeighbour(grid, 'd', 'left')).toBe('b');
    expect(focusNeighbour(grid, 'c', 'left')).toBe('a');
  });

  it('prefers the nearest pane over a farther one with more overlap', () => {
    const tree = row('r', [
      pane('a', ['a1']),
      col('m', [pane('b', ['b1']), pane('c', ['c1'])], [0.2, 0.8]),
      pane('d', ['d1']),
    ]);
    expect(focusNeighbour(tree, 'a', 'right')).toBe('c');
    expect(focusNeighbour(tree, 'b', 'right')).toBe('d');
  });

  it('breaks overlap ties by the closest centre, then document order', () => {
    const grid = (left: readonly number[], right: readonly number[]): SplitNode =>
      row('r', [
        col('l', [pane('t', ['t1']), pane('m', ['m1']), pane('btm', ['btm1'])], left),
        col('rr', [pane('x', ['x1']), pane('y', ['y1'])], right),
      ]);
    // m spans 0.3..0.8; x 0..0.55 and y 0.55..1 overlap it by 0.25 each; y's centre is closer.
    expect(focusNeighbour(grid([0.3, 0.5, 0.2], [0.55, 0.45]), 'm', 'right')).toBe('y');
    // m spans 0.2..0.7; equal overlaps, x's centre is closer.
    expect(focusNeighbour(grid([0.2, 0.5, 0.3], [0.45, 0.55]), 'm', 'right')).toBe('x');
    // Fully symmetric: document order decides.
    expect(focusNeighbour(grid([0.25, 0.5, 0.25], [0.5, 0.5]), 'm', 'right')).toBe('x');
  });
});
