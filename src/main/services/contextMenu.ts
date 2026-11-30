import {
  Menu,
  nativeImage,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type NativeImage,
} from 'electron';
import type { ContextMenuItem } from '@shared/ipc/services/menus';

const SWATCH_PX = 28;

/** A filled anti-aliased circle (retina) used as the icon of colour menu items. */
export function swatchImage(hex: string): NativeImage {
  const r = parseInt(hex.slice(1, 3), 16);
  const g = parseInt(hex.slice(3, 5), 16);
  const b = parseInt(hex.slice(5, 7), 16);
  const buffer = Buffer.alloc(SWATCH_PX * SWATCH_PX * 4);
  const center = SWATCH_PX / 2;
  const radius = SWATCH_PX / 2 - 3;
  for (let y = 0; y < SWATCH_PX; y += 1) {
    for (let x = 0; x < SWATCH_PX; x += 1) {
      const distance = Math.hypot(x + 0.5 - center, y + 0.5 - center);
      const alpha = Math.max(0, Math.min(1, radius - distance + 0.5));
      const offset = (y * SWATCH_PX + x) * 4;
      // BGRA, premultiplied.
      buffer[offset] = Math.round(b * alpha);
      buffer[offset + 1] = Math.round(g * alpha);
      buffer[offset + 2] = Math.round(r * alpha);
      buffer[offset + 3] = Math.round(255 * alpha);
    }
  }
  return nativeImage.createFromBitmap(buffer, {
    width: SWATCH_PX,
    height: SWATCH_PX,
    scaleFactor: 2,
  });
}

function toTemplate(
  items: readonly ContextMenuItem[],
  choose: (id: string) => void,
): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    if (item.type === 'separator') return { type: 'separator' };
    const { id } = item;
    return {
      ...(id !== undefined ? { id } : {}),
      label: item.label ?? '',
      type: item.type ?? 'normal',
      ...(item.checked !== undefined ? { checked: item.checked } : {}),
      enabled: item.enabled ?? true,
      ...(item.accelerator ? { accelerator: item.accelerator, registerAccelerator: false } : {}),
      ...(item.swatch ? { icon: swatchImage(item.swatch) } : {}),
      ...(item.submenu ? { submenu: toTemplate(item.submenu, choose) } : {}),
      ...(id !== undefined
        ? {
            click: () => {
              choose(id);
            },
          }
        : {}),
    };
  });
}

/** Shows a native context menu; resolves the chosen item's id, or null when dismissed. */
export function popupContextMenu(
  window: BrowserWindow,
  items: readonly ContextMenuItem[],
): Promise<string | null> {
  return new Promise((resolve) => {
    const menu = Menu.buildFromTemplate(toTemplate(items, resolve));
    menu.popup({
      window,
      // On macOS the close callback can run before the chosen item's click handler, so the
      // "dismissed" answer is deferred; a click always settles the promise first.
      callback: () => {
        setTimeout(() => {
          resolve(null);
        }, 150);
      },
    });
  });
}
