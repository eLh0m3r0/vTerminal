import { savedCommandList } from '../../savedCommands/model';
import { setting } from '../define';

/**
 * Saved commands (Settings › Saved Commands, SPEC §4.2): a list of
 * `{ id, name, command, target?, folder?, path?, scope? }`. Their shortcuts live in
 * `keybindings` under `savedCommands.run.<id>`, like any other command's.
 */
export const savedCommandSettings = {
  savedCommands: setting(savedCommandList, []),
};
