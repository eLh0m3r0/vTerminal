import { describe, expect, it } from 'vitest';
import { minExtent, type LayoutNode } from '@shared/layout';
import { menuBinding, parseKeybinding, type Keybinding } from '@shared/commands/keybinding';
import { splitTitle } from '../../../src/renderer/features/panes/titles';
import { selectionPath } from '../../../src/renderer/features/terminal/pathLinks';

const pane = (id: string): LayoutNode => ({
  type: 'pane',
  id,
  items: [{ id: `${id}-item`, type: 'search', props: { query: '' } }],
  activeItemId: `${id}-item`,
});

describe('splitTitle (middle truncation keeps the extension)', () => {
  it('splits file names into stem, extension and an optional suffix', () => {
    expect(splitTitle('render-component.tsx')).toEqual({
      stem: 'render-component',
      extension: '.tsx',
      suffix: '',
    });
    expect(splitTitle('README.md (Preview)')).toEqual({
      stem: 'README',
      extension: '.md',
      suffix: ' (Preview)',
    });
    expect(splitTitle('archive.tar.gz')).toEqual({
      stem: 'archive.tar',
      extension: '.gz',
      suffix: '',
    });
  });

  it('leaves titles without an extension whole', () => {
    for (const title of ['Settings', 'zsh — project', '.gitignore', 'Search: a.b c'])
      expect(splitTitle(title)).toEqual({ stem: title, extension: '', suffix: '' });
  });
});

describe('minExtent (pane minimum sizes)', () => {
  const row: LayoutNode = {
    type: 'split',
    id: 'r',
    direction: 'row',
    children: [
      pane('a'),
      {
        type: 'split',
        id: 'c',
        direction: 'column',
        children: [pane('b'), pane('c')],
        sizes: [0.5, 0.5],
      },
    ],
    sizes: [0.5, 0.5],
  };

  it('adds up along the split direction and takes the largest across it', () => {
    expect(minExtent(pane('x'), 'width', 280, 1)).toBe(280);
    expect(minExtent(row, 'width', 280, 1)).toBe(561);
    expect(minExtent(row, 'height', 140, 1)).toBe(281);
  });
});

describe('selectionPath (Open Selection as Path)', () => {
  it('accepts a selection that is exactly a path, with a position', () => {
    expect(selectionPath('src/app.ts:12:3')).toMatchObject({
      path: 'src/app.ts',
      line: 12,
      column: 3,
    });
    expect(selectionPath('  ~/notes.md \n')).toMatchObject({ path: '~/notes.md' });
    expect(selectionPath('notes.md')).toMatchObject({ path: 'notes.md' });
  });

  it('rejects prose, several lines and URLs', () => {
    expect(selectionPath('see src/app.ts for details')).toBeNull();
    expect(selectionPath('src/a.ts\nsrc/b.ts')).toBeNull();
    expect(selectionPath('https://example.com/a.ts')).toBeNull();
    expect(selectionPath('')).toBeNull();
  });
});

describe('menuBinding', () => {
  const parse = (text: string): Keybinding => {
    const binding = parseKeybinding(text);
    if (!binding) throw new Error(text);
    return binding;
  };

  it('never shows a bare key in a menu, but does show F-keys and chords', () => {
    expect(menuBinding([parse('Enter'), parse('F2')])?.key).toBe('F2');
    expect(menuBinding([parse('Enter')])).toBeUndefined();
    expect(menuBinding([parse('Cmd+Backspace')])?.meta).toBe(true);
  });
});
