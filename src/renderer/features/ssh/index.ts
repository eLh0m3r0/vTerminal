/** SSH feature wiring for the renderer: state sync, reconnect bookkeeping, commands. */
import { registerCommandHandlers } from '../../commands/registry';
import { installReconnectReset } from './RemoteExitOverlay';
import { installSshRuntime, openAddSshDialog } from './store';

export function installSsh(): void {
  installSshRuntime();
  installReconnectReset();
  registerCommandHandlers({
    'workspace.addSsh': () => {
      openAddSshDialog();
    },
  });
}
