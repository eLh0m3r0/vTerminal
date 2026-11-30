/** Commands that open Settings at a section (Help menu). */
import { registerCommandHandlers } from '../../commands/registry';
import { openSettings } from '../../workbench/open';

export function installSettingsCommands(): void {
  registerCommandHandlers({
    'help.keyboardShortcuts': () => {
      openSettings('keybindings');
    },
    'help.privacy': () => {
      openSettings('privacy');
    },
  });
}
