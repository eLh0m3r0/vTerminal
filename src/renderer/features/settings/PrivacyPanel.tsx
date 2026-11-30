/** Privacy (SPEC §14 P2): the no-network statement and live memory of every app process. */
import { useEffect, useState } from 'react';
import type { ProcessMemory } from '@shared/ipc/services/appearance';
import { Icon } from '../../components/Icon';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { useSettings } from '../../store/settings';
import { logWarning } from '../../workbench/report';

const REFRESH_MS = 2000;
const KINDS = ['app', 'renderer', 'gpu', 'utility', 'daemon', 'other'] as const;

function useProcessMemory(): ProcessMemory[] | null | 'failed' {
  const [list, setList] = useState<ProcessMemory[] | null | 'failed'>(null);
  useEffect(() => {
    let live = true;
    let timer: number | null = null;
    // Only while the panel is on screen and the window is visible: a hidden window stops the
    // timer altogether (no wake-ups) and becoming visible again refreshes at once.
    const schedule = (): void => {
      if (live && !document.hidden) timer = window.setTimeout(load, REFRESH_MS);
    };
    const load = (): void => {
      timer = null;
      call(bridge.appearance.processMemory())
        .then((next) => {
          if (live) setList(next);
        })
        .catch((error: unknown) => {
          logWarning('reading process memory failed', error);
          if (live) setList('failed');
        })
        .finally(schedule);
    };
    const onVisibility = (): void => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
      if (!document.hidden) load();
    };
    document.addEventListener('visibilitychange', onVisibility);
    load();
    return () => {
      live = false;
      document.removeEventListener('visibilitychange', onVisibility);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);
  return list;
}

export function PrivacyPanel(): React.JSX.Element {
  const t = useT();
  const locale = useSettings((state) => state.translator.locale);
  const memory = useProcessMemory();
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const mb = (bytes: number): string => `${format.format(bytes / (1024 * 1024))} MB`;
  const rows =
    memory === null || memory === 'failed'
      ? []
      : KINDS.flatMap((kind) => {
          const processes = memory.filter((entry) => entry.kind === kind);
          if (processes.length === 0) return [];
          return [
            {
              kind,
              count: processes.length,
              bytes: processes.reduce((sum, entry) => sum + entry.bytes, 0),
            },
          ];
        });
  const total = rows.reduce((sum, row) => sum + row.bytes, 0);
  return (
    <div className="privacy">
      <div className="privacy__statement">
        <span className="privacy__icon" aria-hidden="true">
          <Icon name="shield" size={20} />
        </span>
        <div>
          <p className="privacy__lead">{t('settings.privacy.statement')}</p>
          <p className="privacy__detail">{t('settings.privacy.enforced')}</p>
        </div>
      </div>
      <div className="settings-group" role="group" aria-label={t('settings.privacy.memoryTitle')}>
        <h3 className="settings-group__title">{t('settings.privacy.memoryTitle')}</h3>
        <div className="settings-card">
          <p className="settings-card__intro">{t('settings.privacy.memoryHint')}</p>
          {memory === 'failed' && (
            <p className="settings-card__empty">{t('settings.privacy.unavailable')}</p>
          )}
          {memory === null && <p className="settings-card__empty">{t('common.loading')}</p>}
          {rows.length > 0 && (
            <table className="memory-table">
              <thead>
                <tr>
                  <th scope="col">{t('settings.privacy.process')}</th>
                  <th scope="col">{t('settings.privacy.memory')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.kind} data-process-kind={row.kind}>
                    <td>
                      {t(`settings.privacy.kinds.${row.kind}`)}
                      {row.count > 1 && <span className="memory-table__count">×{row.count}</span>}
                    </td>
                    <td>
                      <span
                        className="memory-table__bar"
                        style={{ '--share': total ? row.bytes / total : 0 } as React.CSSProperties}
                      />
                      <span className="memory-table__value">{mb(row.bytes)}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <th scope="row">{t('settings.privacy.total')}</th>
                  <td>{mb(total)}</td>
                </tr>
              </tfoot>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
