/** Settings › Agents › Usage: the opt-in Claude Code limits bridge and the current limits. */
import { useCallback, useEffect, useState } from 'react';
import type { BridgeResult, BridgeStatus } from '@shared/usage/limits';
import { useT } from '../../i18n';
import { bridge, call } from '../../ipc';
import { logWarning } from '../../workbench/report';
import { Toggle } from '../settings/controls';
import { ClaudeLimitsList } from './LimitsList';
import { useUsage } from './UsageStatusItem';

/** The bridge state (reads only), refreshed after each action. */
export function useBridgeStatus(): {
  readonly status: BridgeStatus | null;
  readonly apply: (action: 'bridgeInstall' | 'bridgeUninstall') => Promise<BridgeResult | null>;
} {
  const [status, setStatus] = useState<BridgeStatus | null>(null);
  useEffect(() => {
    let live = true;
    call(bridge.usage.bridgeStatus()).then(
      (value) => {
        if (live) setStatus(value);
      },
      (error: unknown) => {
        logWarning('usage bridge', error);
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const apply = useCallback(async (action: 'bridgeInstall' | 'bridgeUninstall') => {
    try {
      const result = await call(bridge.usage[action]());
      setStatus(result.status);
      return result;
    } catch (error) {
      logWarning('usage bridge', error);
      return null;
    }
  }, []);
  return { status, apply };
}

export function ClaudeBridgePanel(): React.JSX.Element {
  const t = useT();
  const { status, apply } = useBridgeStatus();
  const summary = useUsage((state) => state.summary);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);
  const on = status?.state === 'installed' || status?.state === 'replaced';
  const limits = summary?.claude.limits ?? null;
  return (
    <div className="settings-card claude-bridge" data-bridge-state={status?.state}>
      <div className="setting-row">
        <div className="setting-row__text">
          <span className="setting-row__label" id="claude-bridge-label">
            {t('settings.claudeBridge.toggle')}
          </span>
          <span className="setting-row__hint">{t('settings.claudeBridge.explain')}</span>
        </div>
        <div className="setting-row__control">
          <Toggle
            value={on}
            labelledBy="claude-bridge-label"
            disabled={status === null || status.state === 'unreadable'}
            onChange={() => {
              setFailed(false);
              void apply(on ? 'bridgeUninstall' : 'bridgeInstall').then((result) => {
                if (result && !result.ok) setFailed(true);
              });
            }}
          />
        </div>
      </div>
      {status && (
        <p className="settings-card__intro" role="status" data-bridge-message="">
          {t(`settings.claudeBridge.state.${status.state}`)}{' '}
          <span className="setting-row__hint--mono">
            {t('settings.claudeBridge.file', { path: status.configFile })}
          </span>
        </p>
      )}
      {failed && (
        <p className="settings-card__intro" role="alert">
          {t('settings.claudeBridge.failed')}
        </p>
      )}
      <div className="claude-bridge__limits">
        <span className="setting-row__label">{t('settings.claudeBridge.current')}</span>
        {limits ? (
          <ClaudeLimitsList limits={limits} now={now} />
        ) : (
          <p className="usage__meta">{t('settings.claudeBridge.none')}</p>
        )}
      </div>
    </div>
  );
}
