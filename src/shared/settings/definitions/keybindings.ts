import { parseKeybinding } from '../../commands/keybinding';
import * as v from '../../schema';
import { setting } from '../define';

const binding = v.refine(v.string({ min: 1, max: 100 }), (text) =>
  parseKeybinding(text) ? null : `"${text}" is not a valid keybinding`,
);

/**
 * User keybinding overrides: command id → binding, list of bindings, or null to unbind.
 * Example: { "pane.splitRight": "Cmd+E", "terminal.clear": null }
 */
export const keybindingSettings = {
  keybindings: setting(
    v.record(v.union([binding, v.array(binding, { max: 8 }), v.literal(null)]), { maxKeys: 1000 }),
    {},
  ),
};
