import { describe, expect, it } from 'vitest';
import {
  allItems,
  createLayout,
  createPane,
  findItem,
  findPane,
  findParentSplit,
  listPanes,
  normalize,
  paneIds,
  parseLayout,
  validateLayout,
  type LayoutNode,
} from '@shared/layout';
import { col, pane, row, shape, sizesOf, term } from './helpers';

const tree = row(
  'r',
  [pane('a', ['a1', 'a2']), col('c', [pane('b', ['b1']), pane('d', ['d1'])])],
  [0.4, 0.6],
);

describe('construction', () => {
  it('createPane makes a single-item pane with that item active', () => {
    expect(createPane('p', term('i'))).toEqual({
      type: 'pane',
      id: 'p',
      items: [term('i')],
      activeItemId: 'i',
    });
  });

  it('createLayout produces a valid one-pane layout', () => {
    const layout = createLayout('p', term('i'));
    expect(validateLayout(layout)).toEqual([]);
    expect(shape(layout)).toBe('p[*i]');
  });
});

describe('queries', () => {
  it('lists panes in document order', () => {
    expect(listPanes(tree).map((p) => p.id)).toEqual(['a', 'b', 'd']);
    expect(paneIds(tree)).toEqual(['a', 'b', 'd']);
  });

  it('lists all items in document order', () => {
    expect(allItems(tree).map((i) => i.id)).toEqual(['a1', 'a2', 'b1', 'd1']);
  });

  it('finds panes and items', () => {
    expect(findPane(tree, 'd')?.id).toBe('d');
    expect(findPane(tree, 'missing')).toBeNull();
    expect(findPane(tree, 'c')).toBeNull();
    const location = findItem(tree, 'a2');
    expect(location?.pane.id).toBe('a');
    expect(location?.item.id).toBe('a2');
    expect(findItem(tree, 'nope')).toBeNull();
  });

  it('finds the parent split and index of any node', () => {
    expect(findParentSplit(tree, 'a')).toMatchObject({ index: 0, split: { id: 'r' } });
    expect(findParentSplit(tree, 'c')).toMatchObject({ index: 1, split: { id: 'r' } });
    expect(findParentSplit(tree, 'd')).toMatchObject({ index: 1, split: { id: 'c' } });
    expect(findParentSplit(tree, 'r')).toBeNull();
    expect(findParentSplit(pane('x', ['x1']), 'x')).toBeNull();
  });
});

describe('normalize', () => {
  it('returns the same reference for an already normal tree', () => {
    expect(normalize(tree)).toBe(tree);
    const single = pane('p', ['i']);
    expect(normalize(single)).toBe(single);
  });

  it('drops empty panes and returns null for an empty tree', () => {
    const empty: LayoutNode = { type: 'pane', id: 'p', items: [], activeItemId: 'x' };
    expect(normalize(empty)).toBeNull();
    expect(normalize(row('r', [empty, empty]))).toBeNull();
    expect(normalize(row('r', []))).toBeNull();
  });

  it('repairs an invalid active item', () => {
    expect(shape(normalize(pane('p', ['i', 'j'], 'gone')))).toBe('p[*i,j]');
  });

  it('collapses single-child splits', () => {
    expect(shape(normalize(row('r', [pane('a', ['a1'])], [1])))).toBe('a[*a1]');
    expect(shape(normalize(row('r', [col('c', [pane('a', ['a1'])], [1])], [1])))).toBe('a[*a1]');
  });

  it('flattens same-direction nesting, scaling sizes by the parent share', () => {
    const nested = row(
      'r',
      [pane('a', ['a1']), row('inner', [pane('b', ['b1']), pane('c', ['c1'])], [0.25, 0.75])],
      [0.6, 0.4],
    );
    const result = normalize(nested);
    expect(shape(result)).toBe('R(a[*a1] b[*b1] c[*c1])');
    const sizes = sizesOf(result);
    expect(sizes[0]).toBeCloseTo(0.6);
    expect(sizes[1]).toBeCloseTo(0.1);
    expect(sizes[2]).toBeCloseTo(0.3);
  });

  it('flattens after a collapse exposes a same-direction child', () => {
    const empty: LayoutNode = { type: 'pane', id: 'e', items: [], activeItemId: 'x' };
    const nested = row('r', [
      pane('a', ['a1']),
      col('c', [empty, row('i', [pane('b', ['b1']), pane('d', ['d1'])])]),
    ]);
    const result = normalize(nested);
    expect(shape(result)).toBe('R(a[*a1] b[*b1] d[*d1])');
    expect(validateLayout(result as LayoutNode)).toEqual([]);
  });

  it('redistributes the size of dropped children proportionally', () => {
    const empty: LayoutNode = { type: 'pane', id: 'e', items: [], activeItemId: 'x' };
    const result = normalize(
      row('r', [pane('a', ['a1']), empty, pane('b', ['b1'])], [0.2, 0.4, 0.4]),
    );
    const sizes = sizesOf(result);
    expect(sizes[0]).toBeCloseTo(1 / 3);
    expect(sizes[1]).toBeCloseTo(2 / 3);
  });

  it('replaces unusable sizes by equal shares', () => {
    for (const sizes of [[0.5], [0, 1], [-1, 2], [Number.NaN, 1], [Number.POSITIVE_INFINITY, 1]]) {
      const result = normalize(row('r', [pane('a', ['a1']), pane('b', ['b1'])], sizes));
      expect(sizesOf(result)).toEqual([0.5, 0.5]);
    }
  });

  it('rescales sizes that do not sum to 1', () => {
    const result = normalize(row('r', [pane('a', ['a1']), pane('b', ['b1'])], [1, 3]));
    expect(sizesOf(result)).toEqual([0.25, 0.75]);
  });
});

describe('validateLayout', () => {
  it('accepts valid trees', () => {
    expect(validateLayout(tree)).toEqual([]);
  });

  it('reports every kind of violation', () => {
    const problems = (node: LayoutNode) => validateLayout(node).join('\n');
    expect(problems(row('r', []))).toMatch(/is empty/);
    expect(problems(row('r', [pane('a', ['a1'])], [1]))).toMatch(/single child/);
    expect(problems(row('r', [pane('a', ['a1']), pane('b', ['b1'])], [1]))).toMatch(
      /1 sizes for 2 children/,
    );
    expect(problems(row('r', [pane('a', ['a1']), pane('b', ['b1'])], [0, 1]))).toMatch(
      /positive finite/,
    );
    expect(problems(row('r', [pane('a', ['a1']), pane('b', ['b1'])], [0.5, 0.6]))).toMatch(
      /sum to/,
    );
    expect(
      problems(row('r', [pane('a', ['a1']), row('i', [pane('b', ['b1']), pane('c', ['c1'])])])),
    ).toMatch(/same direction/);
    expect(problems(row('r', [pane('a', ['x']), pane('b', ['x'])]))).toMatch(/duplicate id "x"/);
    expect(problems(row('a', [pane('a', ['a1']), pane('b', ['b1'])]))).toMatch(/duplicate id "a"/);
    expect(problems({ type: 'pane', id: 'p', items: [], activeItemId: 'x' })).toMatch(/no items/);
    expect(problems(pane('p', ['i'], 'other'))).toMatch(/active item "other"/);
  });

  it('tolerates floating point drift within 1e-9', () => {
    expect(
      validateLayout(row('r', [pane('a', ['a1']), pane('b', ['b1'])], [0.5, 0.5 + 1e-10])),
    ).toEqual([]);
  });
});

describe('parseLayout', () => {
  it('round-trips a valid layout through JSON', () => {
    expect(parseLayout(JSON.parse(JSON.stringify(tree)))).toEqual(tree);
  });

  it('normalises repairable input', () => {
    const raw = {
      type: 'split',
      id: 'r',
      direction: 'row',
      children: [pane('a', ['a1'])],
      sizes: [7],
    };
    expect(shape(parseLayout(raw))).toBe('a[*a1]');
  });

  it('rejects malformed, empty or duplicate-id layouts', () => {
    expect(parseLayout(null)).toBeNull();
    expect(parseLayout({ type: 'grid' })).toBeNull();
    expect(parseLayout({ ...pane('a', ['a1']), extra: true })).toBeNull();
    expect(
      parseLayout({ type: 'pane', id: 'bad id', items: [term('i')], activeItemId: 'i' }),
    ).toBeNull();
    expect(parseLayout({ type: 'pane', id: 'p', items: [], activeItemId: 'i' })).toBeNull();
    expect(
      parseLayout({
        type: 'pane',
        id: 'p',
        items: [{ id: 'i', type: 'nope', props: {} }],
        activeItemId: 'i',
      }),
    ).toBeNull();
    expect(parseLayout(row('r', [pane('a', ['x']), pane('b', ['x'])]))).toBeNull();
    expect(
      parseLayout({ ...row('r', [pane('a', ['a1']), pane('b', ['b1'])]), direction: 'diagonal' }),
    ).toBeNull();
  });
});
