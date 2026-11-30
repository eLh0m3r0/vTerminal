import type { ConnectionProblem, ConnectionStatus } from '@shared/ssh/connection';
import { Icon } from '../../components/Icon';
import { useT } from '../../i18n';

const KEYS = {
  auth: 'auth',
  'host-key-unknown': 'hostKeyUnknown',
  'host-key-changed': 'hostKeyChanged',
  unreachable: 'unreachable',
  other: 'other',
} as const satisfies Record<ConnectionProblem, string>;

/** Plain-language explanation of a failed connection attempt, with ssh's own message verbatim. */
export function ProblemNotice({
  status,
  target,
}: {
  readonly status: ConnectionStatus;
  readonly target: string;
}): React.JSX.Element | null {
  const t = useT();
  if (status.problem === undefined) return null;
  const key = KEYS[status.problem];
  const severe = status.problem === 'host-key-changed' || status.problem === 'unreachable';
  return (
    <div
      className={`ssh-problem${severe ? ' ssh-problem--error' : ''}`}
      role="alert"
      data-problem={status.problem}
    >
      <Icon name={severe ? 'error' : 'warning'} size={16} className="ssh-problem__icon" />
      <div className="ssh-problem__text">
        <p className="ssh-problem__title">{t(`ssh.problems.${key}.title`, { host: target })}</p>
        <p className="ssh-problem__body">{t(`ssh.problems.${key}.body`)}</p>
        {status.message !== undefined && (
          <>
            <p className="ssh-problem__label">{t('ssh.dialog.sshSays')}</p>
            <pre className="ssh-problem__message">{status.message}</pre>
          </>
        )}
      </div>
    </div>
  );
}
