import { describe, expect, it } from 'vitest';
import {
  addItem,
  createPane,
  findItem,
  findPane,
  removeItem,
  removePane,
  replaceItem,
  setActiveItem,
  splitPane,
  updateItem,
  validateLayout,
  type LayoutNode,
} from '@shared/layout';
import type { PaneItem } from '@shared/items';
import { col, editor, ids, pane, row, shape, sizesOf, term } from './helpers';

function valid(node: LayoutNode | null): LayoutNode {
  expect(node).not.toBeNull();
  expect(validateLayout(node as LayoutNode)).toEqual([]);
  return node as LayoutNode;
}

describe('splitPane', () => {
  const single = pane('a', ['a1']);

  it.each([
    ['right', 'R(a[*a1] b[*b1])'],
    ['left', 'R(b[*b1] a[*a1])'],
    ['bottom', 'C(a[*a1] b[*b1])'],
    ['top', 'C(b[*b1] a[*a1])'],
  ] as const)('splits a lone pane to the %s', (side, expected) => {
    const result = valid(splitPane(single, 'a', side, createPane('b', term('b1')), ids()));
    expect(shape(result)).toBe(expected);
    expect(sizesOf(result)).toEqual([0.5, 0.5]);
    expect(result.id).toBe('n1');
  });

  it('joins a parent split of the same direction instead of nesting', () => {
    const tree = row('r', [pane('a', ['a1']), pane('b', ['b1'])], [0.6, 0.4]);
    const result = valid(splitPane(tree, 'a', 'right', createPane('c', term('c1')), ids()));
    expect(shape(result)).toBe('R(a[*a1] c[*c1] b[*b1])');
    expect(sizesOf(result)).toEqual([0.3, 0.3, 0.4]);
    expect(result.id).toBe('r');
  });

  it('inserts before the target when splitting left within a row', () => {
    const tree = row('r', [pane('a', ['a1']), pane('b', ['b1'])], [0.6, 0.4]);
    const result = valid(splitPane(tree, 'b', 'left', createPane('c', term('c1')), ids()));
    expect(shape(result)).toBe('R(a[*a1] c[*c1] b[*b1])');
    expect(sizesOf(result)).toEqual([0.6, 0.2, 0.2]);
  });

  it('nests a perpendicular split in place of the target', () => {
    const tree = row('r', [pane('a', ['a1']), pane('b', ['b1'])], [0.6, 0.4]);
    const result = valid(splitPane(tree, 'b', 'bottom', createPane('c', term('c1')), ids()));
    expect(shape(result)).toBe('R(a[*a1] C(b[*b1] c[*c1]))');
    expect(sizesOf(result)).toEqual([0.6, 0.4]);
  });

  it('returns the same tree for an unknown target', () => {
    expect(splitPane(single, 'zzz', 'right', createPane('b', term('b1')), ids())).toBe(single);
  });

  it('rejects ids that are already used', () => {
    expect(() => splitPane(single, 'a', 'right', createPane('a', term('x')), ids())).toThrow(
      /already in use/,
    );
    expect(() => splitPane(single, 'a', 'right', createPane('b', term('a1')), ids())).toThrow(
      /already in use/,
    );
  });

  it('does not mutate its input', () => {
    const tree = row('r', [pane('a', ['a1']), pane('b', ['b1'])], [0.6, 0.4]);
    const snapshot = JSON.stringify(tree);
    splitPane(tree, 'a', 'right', createPane('c', term('c1')), ids());
    splitPane(tree, 'a', 'top', createPane('c', term('c1')), ids());
    expect(JSON.stringify(tree)).toBe(snapshot);
  });
});

describe('removePane', () => {
  it('returns null when the last pane is removed', () => {
    expect(removePane(pane('a', ['a1']), 'a')).toBeNull();
  });

  it('collapses a split left with one child', () => {
    const tree = row('r', [pane('a', ['a1']), pane('b', ['b1'])]);
    expect(shape(valid(removePane(tree, 'a')))).toBe('b[*b1]');
  });

  it('redistributes the freed size proportionally', () => {
    const tree = row(
      'r',
      [pane('a', ['a1']), pane('b', ['b1']), pane('c', ['c1'])],
      [0.2, 0.5, 0.3],
    );
    const result = valid(removePane(tree, 'b'));
    const sizes = sizesOf(result);
    expect(sizes[0]).toBeCloseTo(0.4);
    expect(sizes[1]).toBeCloseTo(0.6);
  });

  it('flattens when a collapse exposes a same-direction child', () => {
    const tree = row(
      'r',
      [
        pane('x', ['x1']),
        col('c', [pane('a', ['a1']), row('i', [pane('b', ['b1']), pane('d', ['d1'])])]),
      ],
      [0.5, 0.5],
    );
    const result = valid(removePane(tree, 'a'));
    expect(shape(result)).toBe('R(x[*x1] b[*b1] d[*d1])');
    expect(sizesOf(result)).toEqual([0.5, 0.25, 0.25]);
  });

  it('ignores unknown panes', () => {
    const tree = row('r', [pane('a', ['a1']), pane('b', ['b1'])]);
    expect(removePane(tree, 'nope')).toBe(tree);
  });
});

describe('items', () => {
  const tree = row('r', [pane('a', ['a1', 'a2']), pane('b', ['b1'])]);

  it('adds an item at the end and activates it by default', () => {
    const result = valid(addItem(tree, 'b', term('b2')));
    expect(shape(result)).toBe('R(a[*a1,a2] b[b1,*b2])');
  });

  it('adds at an index without activating', () => {
    const result = valid(addItem(tree, 'a', term('x'), { index: 1, activate: false }));
    expect(shape(result)).toBe('R(a[*a1,x,a2] b[*b1])');
  });

  it('clamps out-of-range indices', () => {
    expect(shape(addItem(tree, 'a', term('x'), { index: -5 }))).toBe('R(a[*x,a1,a2] b[*b1])');
    expect(shape(addItem(tree, 'a', term('x'), { index: 99 }))).toBe('R(a[a1,a2,*x] b[*b1])');
  });

  it('rejects duplicate ids and ignores unknown panes', () => {
    expect(() => addItem(tree, 'a', term('b1'))).toThrow(/already in use/);
    expect(addItem(tree, 'zzz', term('x'))).toBe(tree);
  });

  it('sets the active item, ignoring no-ops and foreign items', () => {
    expect(shape(setActiveItem(tree, 'a', 'a2'))).toBe('R(a[a1,*a2] b[*b1])');
    expect(setActiveItem(tree, 'a', 'a1')).toBe(tree);
    expect(setActiveItem(tree, 'a', 'b1')).toBe(tree);
    expect(setActiveItem(tree, 'zzz', 'a1')).toBe(tree);
  });

  it('updates item props keeping identity', () => {
    const result = updateItem(tree, 'a2', (item) =>
      item.type === 'terminal' ? { ...item, props: { ...item.props, cwd: '/var' } } : item,
    );
    const updated = findItem(result, 'a2')?.item;
    expect(updated?.type === 'terminal' && updated.props.cwd).toBe('/var');
    expect(updateItem(tree, 'a2', (item) => item)).toBe(tree);
    expect(updateItem(tree, 'nope', (item) => item)).toBe(tree);
    expect(() => updateItem(tree, 'a2', () => term('other'))).toThrow(/keep the item id/);
    expect(() => updateItem(tree, 'a2', () => editor('a2'))).toThrow(/keep the item id/);
  });

  it('replaces an item, moving activity to the replacement', () => {
    const result = valid(replaceItem(tree, 'a1', editor('e1')));
    expect(shape(result)).toBe('R(a[*e1,a2] b[*b1])');
    const inactive = valid(replaceItem(tree, 'a2', editor('e2')));
    expect(shape(inactive)).toBe('R(a[*a1,e2] b[*b1])');
    expect(replaceItem(tree, 'nope', editor('x'))).toBe(tree);
    expect(() => replaceItem(tree, 'a1', editor('b1'))).toThrow(/already in use/);
    const sameId: PaneItem = editor('a1');
    expect(shape(replaceItem(tree, 'a1', sameId))).toBe('R(a[*a1,a2] b[*b1])');
  });

  describe('removeItem', () => {
    it('activates the item now at the same index, else the previous one', () => {
      const three = pane('p', ['i1', 'i2', 'i3'], 'i2');
      expect(shape(removeItem(three, 'i2'))).toBe('p[i1,*i3]');
      const last = pane('p', ['i1', 'i2', 'i3'], 'i3');
      expect(shape(removeItem(last, 'i3'))).toBe('p[i1,*i2]');
      const first = pane('p', ['i1', 'i2'], 'i1');
      expect(shape(removeItem(first, 'i1'))).toBe('p[*i2]');
    });

    it('keeps the active item when another item is removed', () => {
      expect(shape(removeItem(pane('p', ['i1', 'i2', 'i3'], 'i3'), 'i1'))).toBe('p[i2,*i3]');
    });

    it('removes an emptied pane and collapses its split', () => {
      const result = valid(removeItem(tree, 'b1'));
      expect(shape(result)).toBe('a[*a1,a2]');
    });

    it('returns null when the last item disappears', () => {
      expect(removeItem(pane('p', ['i']), 'i')).toBeNull();
    });

    it('ignores unknown items', () => {
      expect(removeItem(tree, 'nope')).toBe(tree);
    });
  });

  it('never mutates inputs', () => {
    const snapshot = JSON.stringify(tree);
    addItem(tree, 'a', term('x'));
    removeItem(tree, 'a1');
    setActiveItem(tree, 'a', 'a2');
    replaceItem(tree, 'a1', editor('e'));
    expect(JSON.stringify(tree)).toBe(snapshot);
    expect(findPane(tree, 'a')?.items).toHaveLength(2);
  });
});
