/** Small settings panels: settings.json, workspace colours, notification permission help. */
import { WORKSPACE_COLORS } from '@shared/themes/types';
import { Button } from '../../components/Button';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { setWorkspaceColor, useWorkspaces } from '../../store/workspace';
import { runMainCommand } from '../../workbench/actions';
import { reportError } from '../../workbench/report';
import { userMessage } from '../../workbench/errors';

export function SettingsFilePanel(): React.JSX.Element {
  const t = useT();
  return (
    <div className="info-panel">
      <p className="info-panel__text">{t('settings.openFileHint')}</p>
      <Button
        icon="file"
        onClick={() => {
          runMainCommand('app.openSettingsFile');
        }}
      >
        {t('settings.openFile')}
      </Button>
    </div>
  );
}

export function WorkspaceColorsPanel(): React.JSX.Element {
  const t = useT();
  const workspaces = useWorkspaces((state) => state.workspaces);
  return (
    <div className="settings-card">
      <p className="settings-card__intro">{t('settings.workspaceColors.hint')}</p>
      {workspaces.length === 0 && (
        <p className="settings-card__empty">{t('settings.workspaceColors.empty')}</p>
      )}
      {workspaces.map((workspace) => (
        <div className="setting-row" key={workspace.id} data-workspace-id={workspace.id}>
          <div className="setting-row__text">
            <span className="setting-row__label" id={`ws-color-${workspace.id}`}>
              {workspace.name}
            </span>
            <span className="setting-row__hint setting-row__hint--mono">{workspace.root}</span>
          </div>
          <div className="setting-row__control">
            <span
              className="swatch-picker"
              role="radiogroup"
              aria-labelledby={`ws-color-${workspace.id}`}
            >
              {WORKSPACE_COLORS.map((color) => {
                const label = t(`workspaces.colors.${color}`);
                return (
                  <button
                    key={color}
                    type="button"
                    role="radio"
                    aria-checked={workspace.color === color}
                    aria-label={t('settings.workspaceColors.choose', {
                      workspace: workspace.name,
                      color: label,
                    })}
                    title={label}
                    className={`color-field__swatch${workspace.color === color ? ' color-field__swatch--checked' : ''}`}
                    style={{ '--swatch': `var(--workspace-${color})` } as React.CSSProperties}
                    onClick={() => {
                      setWorkspaceColor(workspace.id, color);
                    }}
                  />
                );
              })}
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}

export function NotificationsInfo(): React.JSX.Element {
  const t = useT();
  const run = (fn: () => Promise<unknown>): void => {
    fn().catch((error: unknown) => {
      reportError(
        'notices.openFailed',
        { target: 'notifications', message: userMessage(error) },
        error,
      );
    });
  };
  return (
    <div className="info-panel">
      <p className="info-panel__text">{t('settings.notificationsPanel.permission')}</p>
      <p className="info-panel__text info-panel__text--muted">
        {t('settings.notificationsPanel.statusProtocol')}
      </p>
      <div className="info-panel__actions">
        <Button
          icon="bell"
          onClick={() => {
            run(() => call(bridge.agents.testNotification()));
          }}
        >
          {t('settings.notificationsPanel.test')}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            run(() => call(bridge.agents.openSystemSettings()));
          }}
        >
          {t('settings.notificationsPanel.openSystem')}
        </Button>
      </div>
    </div>
  );
}
