/** SSH connection states pushed by main, and whether the "Connect to SSH Host" dialog is open. */
import { create } from 'zustand';
import { expectTypeahead } from '../../workbench/typeahead';
import type { ConnectionStatus } from '@shared/ssh/connection';
import { bridge, call } from '../../ipc';
import { logWarning } from '../../workbench/report';

interface SshState {
  readonly statuses: Readonly<Record<string, ConnectionStatus>>;
  readonly dialogOpen: boolean;
}

export const useSsh = create<SshState>(() => ({ statuses: {}, dialogOpen: false }));

export function setConnectionStatus(status: ConnectionStatus): void {
  useSsh.setState((state) => ({ statuses: { ...state.statuses, [status.target]: status } }));
}

/** Status of a destination; unknown destinations count as disconnected. */
export function useConnection(target: string | undefined): ConnectionStatus | null {
  return useSsh((state) => (target === undefined ? null : (state.statuses[target] ?? null)));
}

export function connectionOf(target: string): ConnectionStatus {
  return useSsh.getState().statuses[target] ?? { target, state: 'disconnected' };
}

export function openAddSshDialog(): void {
  // The dialog may still be loading: keep what is typed meanwhile (QA Q2).
  if (!useSsh.getState().dialogOpen) expectTypeahead();
  useSsh.setState({ dialogOpen: true });
}

export function closeAddSshDialog(): void {
  useSsh.setState({ dialogOpen: false });
}

/** Subscribes to state changes from main. Call once at startup. */
export function installSshRuntime(): void {
  bridge.ssh.on('status', setConnectionStatus);
  call(bridge.ssh.statuses())
    .then((statuses) => {
      for (const status of statuses)
        if (!useSsh.getState().statuses[status.target]) setConnectionStatus(status);
    })
    .catch((error: unknown) => {
      logWarning('reading SSH connection states failed', error);
    });
}
