/** Settings › General › Updates: the installed version, where updates stand, check / restart. */
import { useEffect, useState } from 'react';
import type { Translate } from '@shared/i18n';
import type { UpdateStatus } from '@shared/ipc/services/updates';
import { Button } from '../../components/Button';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSettings } from '../../store/settings';
import { logWarning } from '../../workbench/report';

export function updateStateText(t: Translate, status: UpdateStatus): string {
  const state = status.state;
  switch (state.kind) {
    case 'unavailable':
      return t(`settings.updatesPanel.${state.reason}`);
    case 'idle':
      return t('settings.updatesPanel.idle');
    case 'checking':
      return t('settings.updatesPanel.checking');
    case 'upToDate':
      return t('settings.updatesPanel.upToDate');
    case 'downloading':
      return state.percent === null
        ? t('settings.updatesPanel.downloading', { version: state.version })
        : t('settings.updatesPanel.downloadingPercent', {
            version: state.version,
            percent: Math.round(state.percent),
          });
    case 'ready':
      return t('settings.updatesPanel.ready', { version: state.version });
    case 'failed':
      return t('settings.updatesPanel.failed', { message: state.message });
  }
}

function useUpdateStatus(): UpdateStatus | null {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  useEffect(() => {
    let live = true;
    const off = bridge.updates.on('changed', (next) => {
      setStatus(next);
    });
    call(bridge.updates.status()).then(
      (value) => {
        if (live) setStatus((current) => current ?? value);
      },
      (error: unknown) => {
        logWarning('update status', error);
      },
    );
    return () => {
      live = false;
      off();
    };
  }, []);
  return status;
}

export function UpdatesPanel(): React.JSX.Element {
  const t = useT();
  const locale = useSettings((state) => state.translator.locale);
  const status = useUpdateStatus();
  if (status === null) return <div className="info-panel" data-update-state="" />;
  const kind = status.state.kind;
  const busy = kind === 'checking' || kind === 'downloading';
  const time =
    status.lastCheck === null
      ? null
      : new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
          status.lastCheck,
        );
  return (
    <div className="info-panel" data-update-state={kind}>
      <p className="info-panel__text">
        {t('settings.updatesPanel.version', { version: status.version })}
      </p>
      <p className="info-panel__text" role="status">
        {updateStateText(t, status)}
      </p>
      {time !== null && (
        <p className="info-panel__text info-panel__text--muted">
          {t('settings.updatesPanel.lastCheck', { time })}
        </p>
      )}
      {kind === 'ready' && (
        <p className="info-panel__text info-panel__text--muted">
          {t('settings.updatesPanel.sessions')}
        </p>
      )}
      {kind !== 'unavailable' && (
        <div className="info-panel__actions">
          {kind === 'ready' ? (
            <Button
              variant="primary"
              icon="restart"
              onClick={() => {
                call(bridge.updates.restart()).catch((error: unknown) => {
                  logWarning('restart to update', error);
                });
              }}
            >
              {t('settings.updatesPanel.restart')}
            </Button>
          ) : (
            <Button
              icon="restart"
              disabled={busy}
              onClick={() => {
                call(bridge.updates.check()).catch((error: unknown) => {
                  logWarning('check for updates', error);
                });
              }}
            >
              {t('settings.updatesPanel.check')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
