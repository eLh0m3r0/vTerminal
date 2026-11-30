/** SSH connection state in the left sidebar row and the status bar. */
import type { ConnectionState } from '@shared/ssh/connection';
import type { Workspace } from '@shared/state/schema';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { connectWorkspace, disconnectWorkspace, signInInTerminal } from './actions';
import { useConnection } from './store';
import './ssh.css';

const STATE_KEYS = {
  disconnected: 'ssh.states.disconnected',
  connecting: 'ssh.states.connecting',
  'needs-auth': 'ssh.states.needsAuth',
  connected: 'ssh.states.connected',
  lost: 'ssh.states.lost',
} as const satisfies Record<ConnectionState, string>;

export function useStateLabel(): (state: ConnectionState) => string {
  const t = useT();
  return (state) => t(STATE_KEYS[state]);
}

/** "SSH" pill with a state dot, shown after the workspace name (nothing for local workspaces). */
export function SshBadge({
  workspace,
}: {
  readonly workspace: Workspace;
}): React.JSX.Element | null {
  const t = useT();
  const label = useStateLabel();
  const status = useConnection(workspace.sshHost);
  if (workspace.kind !== 'ssh' || workspace.sshHost === undefined) return null;
  const state = status?.state ?? 'disconnected';
  const text = t('ssh.badgeLabel', { host: workspace.sshHost, state: label(state) });
  return (
    <span className={`ssh-badge ssh-state--${state}`} title={text} data-ssh-state={state}>
      <span className="ssh-badge__dot" aria-hidden="true" />
      <span aria-hidden="true">{t('ssh.badge')}</span>
      <span className="visually-hidden">{text}</span>
    </span>
  );
}

/** Status bar item for the active SSH workspace; opens connect/disconnect actions. */
export function SshStatusItem({
  workspace,
}: {
  readonly workspace: Workspace;
}): React.JSX.Element | null {
  const t = useT();
  const label = useStateLabel();
  const status = useConnection(workspace.sshHost);
  if (workspace.kind !== 'ssh' || workspace.sshHost === undefined) return null;
  const host = workspace.sshHost;
  const state = status?.state ?? 'disconnected';
  const connected = state === 'connected';
  return (
    <button
      type="button"
      className={`status-bar__item ssh-status ssh-state--${state}`}
      aria-label={t('ssh.status.label', { host, state: label(state) })}
      data-ssh-state={state}
      onClick={() => {
        void (async () => {
          const choice = await call(
            bridge.menus.popup(
              connected
                ? [{ id: 'disconnect', label: t('ssh.menu.disconnect') }]
                : [
                    { id: 'connect', label: t('ssh.menu.connect') },
                    { id: 'signIn', label: t('ssh.menu.signIn') },
                  ],
            ),
          );
          if (choice === 'disconnect') await disconnectWorkspace(workspace);
          else if (choice === 'connect') await connectWorkspace(workspace);
          else if (choice === 'signIn') signInInTerminal(workspace);
        })();
      }}
    >
      <span className="ssh-badge__dot" aria-hidden="true" />
      {t('ssh.status.text', { host, state: label(state) })}
    </button>
  );
}
