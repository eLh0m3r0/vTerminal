/** Command palette commands. Call {@link installPalette} once at startup. */
import { registerCommandHandlers } from '../../commands/registry';
import { openPalette } from './state';

export function installPalette(): void {
  registerCommandHandlers({
    'palette.commands': () => {
      openPalette('commands');
    },
    'palette.theme': () => {
      openPalette('themes');
    },
    'palette.language': () => {
      openPalette('languages');
    },
  });
}
