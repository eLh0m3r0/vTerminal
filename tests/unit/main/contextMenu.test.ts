/**
 * Renderer-described context menus → Electron templates. Regression: the workspace "Color"
 * submenu never opened because its parent was built as `type: 'normal'` with a submenu attached,
 * which Electron keeps as a plain item (macOS then shows nothing to open).
 */
import type { MenuItemConstructorOptions } from 'electron';
import { describe, expect, it, vi } from 'vitest';
import type { ContextMenuItem } from '@shared/ipc/services/menus';

vi.mock('electron', () => ({
  Menu: {},
  nativeImage: { createFromBitmap: vi.fn(() => ({ fake: 'image' })) },
}));

const { contextMenuTemplate } = await import('../../../src/main/services/contextMenu');

const items: ContextMenuItem[] = [
  { id: 'rename', label: 'Rename' },
  {
    label: 'Color',
    submenu: [
      { id: 'color:blue', label: 'Blue', type: 'radio', checked: true, swatch: '#3366ff' },
      { id: 'color:green', label: 'Green', type: 'radio', checked: false, swatch: '#33cc66' },
    ],
  },
  { type: 'separator' },
  { id: 'close', label: 'Close' },
];

describe('context menu template', () => {
  it('builds an item with children as a submenu, never as a normal item', () => {
    const template = contextMenuTemplate(items, () => undefined);
    const color = template[1];
    expect(color?.type).toBe('submenu');
    expect(color?.click).toBeUndefined();
    const children = color?.submenu as MenuItemConstructorOptions[];
    expect(children.map((child) => [child.id, child.type, child.checked])).toEqual([
      ['color:blue', 'radio', true],
      ['color:green', 'radio', false],
    ]);
    expect(children[0]?.icon).toEqual({ fake: 'image' });
    // Every other item that carries a submenu is a submenu too (the rule Electron needs).
    const walk = (list: MenuItemConstructorOptions[]): void => {
      for (const item of list) {
        if (item.submenu) {
          expect(item.type).toBe('submenu');
          walk(item.submenu as MenuItemConstructorOptions[]);
        }
      }
    };
    walk(template);
  });

  it('a click inside the submenu answers its id', () => {
    const chosen: string[] = [];
    const template = contextMenuTemplate(items, (id) => chosen.push(id));
    const children = template[1]?.submenu as MenuItemConstructorOptions[];
    (children[1]?.click as () => void)();
    (template[0]?.click as () => void)();
    expect(chosen).toEqual(['color:green', 'rename']);
    expect(template[2]).toEqual({ type: 'separator' });
  });
});
