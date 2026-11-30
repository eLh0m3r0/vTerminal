/**
 * Wraps the file explorer of an SSH workspace: while no master connection exists it shows a
 * "Connect" action instead (which signs in through a terminal when needed); as soon as the
 * connection is up the explorer (children) appears by itself. Local workspaces pass straight
 * through.
 */
import { useState } from 'react';
import type { Workspace } from '@shared/state/schema';
import { Button, IconButton } from '../../components/Button';
import { dismissSshNote } from '../../store/workspace';
import { Icon } from '../../components/Icon';
import { useT } from '../../i18n';
import { connectWorkspace } from './actions';
import { ProblemNotice } from './ProblemNotice';
import { useConnection } from './store';
import './ssh.css';

export function SshConnectGate({
  workspace,
  children,
}: {
  readonly workspace: Workspace | null;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const t = useT();
  const status = useConnection(workspace?.sshHost);
  const [signingIn, setSigningIn] = useState(false);
  if (workspace?.kind !== 'ssh' || workspace.sshHost === undefined) return <>{children}</>;
  const host = workspace.sshHost;
  const state = status?.state ?? 'disconnected';
  if (state === 'connected') {
    return (
      <div className="ssh-gate ssh-gate--connected" data-ssh-gate="connected">
        {!workspace.sshNoteDismissed && (
          // One line; the whole explanation is the (i) tooltip and what screen readers hear.
          <div className="ssh-gate__note" role="note" title={t('ssh.explorer.refreshNote')}>
            <Icon name="info" size={12} />
            <p className="ssh-gate__note-text" aria-hidden="true">
              {t('ssh.explorer.refreshShort')}
            </p>
            <span className="visually-hidden">{t('ssh.explorer.refreshNote')}</span>
            <IconButton
              size="sm"
              icon="close"
              label={t('common.dismiss')}
              onClick={() => {
                dismissSshNote(workspace.id);
              }}
            />
          </div>
        )}
        {children}
      </div>
    );
  }
  const busy = state === 'connecting';
  return (
    <div
      className="ssh-gate"
      data-ssh-gate={state}
      role="region"
      aria-label={t('ssh.explorer.title', { host })}
    >
      <Icon name="server" size={22} className="ssh-gate__icon" />
      <p className="ssh-gate__title">
        {busy
          ? t('ssh.explorer.connecting', { host })
          : state === 'lost'
            ? t('ssh.explorer.lost', { host })
            : t('ssh.explorer.title', { host })}
      </p>
      <p className="ssh-gate__body">
        {signingIn || state === 'needs-auth'
          ? t('ssh.explorer.signInHint')
          : t('ssh.explorer.body')}
      </p>
      {status && status.problem !== undefined && <ProblemNotice status={status} target={host} />}
      <Button
        variant="primary"
        disabled={busy}
        onClick={() => {
          setSigningIn(true);
          void connectWorkspace(workspace);
        }}
      >
        {t('ssh.explorer.connect')}
      </Button>
    </div>
  );
}
