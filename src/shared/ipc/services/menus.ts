import * as v from '../../schema';
import { defineService, invoke } from '../define';

export interface ContextMenuItem {
  readonly id?: string;
  readonly label?: string;
  readonly type?: 'normal' | 'separator' | 'checkbox' | 'radio';
  readonly checked?: boolean;
  readonly enabled?: boolean;
  /** Colour swatch shown as the item's icon (#rrggbb). */
  readonly swatch?: string;
  readonly accelerator?: string;
  readonly submenu?: readonly ContextMenuItem[];
}

export const contextMenuItem: v.Schema<ContextMenuItem> = v.lazy(() =>
  v.object({
    id: v.optional(v.string({ max: 200 })),
    label: v.optional(v.string({ max: 300 })),
    type: v.optional(v.oneOf(['normal', 'separator', 'checkbox', 'radio'])),
    checked: v.optional(v.boolean()),
    enabled: v.optional(v.boolean()),
    swatch: v.optional(v.string({ pattern: /^#[0-9a-fA-F]{6}$/ })),
    accelerator: v.optional(v.string({ max: 100 })),
    submenu: v.optional(v.array(contextMenuItem, { max: 100 })),
  }),
);

/** Native context menus with renderer-localised labels; resolves the chosen item id or null. */
export const menusService = defineService(
  'menus',
  {
    popup: invoke(v.array(contextMenuItem, { max: 100 })).returns<string | null>(),
  },
  {},
);
