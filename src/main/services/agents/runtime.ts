/**
 * Wires agent awareness into the app: the AgentService, macOS notifications, the Dock badge,
 * window/pane focus and the `agents` IPC service. `src/main/index.ts` creates one runtime and
 * forwards session events and user input to it.
 */
import { app, Notification, shell, type BrowserWindow } from 'electron';
import { agentDisplayName } from '@shared/agents/names';
import type { AgentReason, AgentView } from '@shared/agents/machine';
import type { MessageKey, Translator } from '@shared/i18n';
import type { ServiceImpl } from '@shared/ipc/define';
import type { Services } from '@shared/ipc/contract';
import { allItems } from '@shared/layout';
import type { SessionInfo } from '@shared/protocol/messages';
import type { Settings } from '@shared/settings';
import type { AppState } from '@shared/state/schema';
import type { Logger } from '../../log';
import { emitEvent } from '../../ipc/register';
import { nativeNotificationBackend } from '../notifications/nativeBackend';
import { NotificationCenter, type NotificationRequest } from '../notifications/notificationCenter';
import { AgentService, type AgentNotice, type AgentSettings } from './agentService';
import { agentProcessState, foregroundGroupNames } from './processes';

export interface AgentRuntimeOptions {
  readonly settings: () => Settings;
  readonly translator: () => Translator;
  readonly state: () => AppState;
  readonly window: () => BrowserWindow | null;
  /** Test seam `VTERM_E2E_HIDDEN`: revealing a pane never shows or focuses the window. */
  readonly hiddenWindow?: boolean;
  readonly logger: Logger;
}

const SYSTEM_NOTIFICATION_SETTINGS =
  'x-apple.systempreferences:com.apple.Notifications-Settings.extension';

const WAITING_TITLES: Readonly<Record<AgentReason, MessageKey>> = {
  quiet: 'agents.notify.waitingTitle',
  bell: 'agents.notify.waitingTitle',
  notification: 'agents.notify.waitingTitle',
  blocked: 'agents.notify.waitingTitle',
  permission: 'agents.notify.permissionTitle',
  question: 'agents.notify.questionTitle',
  auth: 'agents.notify.authTitle',
  'turn-complete': 'agents.notify.turnCompleteTitle',
  error: 'agents.notify.errorTitle',
};

export function agentSettingsFrom(values: Settings): AgentSettings {
  return {
    enabled: values['agents.enabled'],
    agentNames: values['agents.processNames'],
    waitingAfterMs: values['agents.waitingAfterSeconds'] * 1000,
    commandMinMs: values['notifications.commandMinSeconds'] * 1000,
  };
}

/** "1 h 5 min", "3 min 20 s", "45 s" (localised units). */
export function formatDuration(ms: number, t: Translator['t']): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return t('agents.duration.hoursMinutes', { h, m });
  if (m > 0)
    return s > 0
      ? t('agents.duration.minutesSeconds', { m, s })
      : t('agents.duration.minutes', { m });
  return t('agents.duration.seconds', { s });
}

export function createAgentRuntime(options: AgentRuntimeOptions) {
  let focusedSession: string | null = null;
  let windowFocused = false;

  const t: Translator['t'] = (key, params) => options.translator().t(key, params);

  const workspaceOf = (sessionId: string): string | null => {
    for (const workspace of options.state().workspaces) {
      for (const tab of workspace.tabs) {
        for (const item of allItems(tab.layout)) {
          if (item.type === 'terminal' && item.props.sessionId === sessionId) return workspace.name;
        }
      }
    }
    return null;
  };

  const isWatched = (sessionId: string): boolean => windowFocused && focusedSession === sessionId;

  const reveal = (sessionId: string | null): void => {
    const window = options.window();
    if (!window) return;
    if (!options.hiddenWindow) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    }
    if (sessionId) emitEvent(window.webContents, 'agents', 'reveal', sessionId);
  };

  const notifications = new NotificationCenter({
    backend: nativeNotificationBackend({
      isSupported: () => Notification.isSupported(),
      create: (content) =>
        new Notification({
          title: content.title,
          ...(content.subtitle ? { subtitle: content.subtitle } : {}),
          body: content.body,
          silent: content.silent,
        }),
      logger: options.logger,
    }),
    enabled: () => options.settings()['notifications.enabled'],
    sound: () => options.settings()['notifications.sound'],
    summary: (count) => ({
      title: t('agents.notify.summaryTitle', { count }),
      body: t('agents.notify.summaryBody'),
    }),
    onClick: reveal,
  });

  const agentRequest = (
    sessionId: string,
    view: AgentView,
    title: MessageKey,
  ): NotificationRequest => {
    const workspace = workspaceOf(sessionId);
    return {
      sessionId,
      title: t(title, { agent: agentDisplayName(view.agent) }),
      ...(workspace ? { subtitle: workspace } : {}),
      body: view.message ?? t('agents.notify.clickToShow'),
    };
  };

  const onNotice = (notice: AgentNotice): void => {
    const settings = options.settings();
    switch (notice.kind) {
      case 'agent-waiting':
        if (!settings['notifications.agentWaiting']) return;
        notifications.post(
          agentRequest(
            notice.sessionId,
            notice.view,
            WAITING_TITLES[notice.view.reason ?? 'quiet'],
          ),
        );
        return;
      case 'agent-done':
        if (!settings['notifications.agentDone']) return;
        notifications.post(agentRequest(notice.sessionId, notice.view, 'agents.notify.doneTitle'));
        return;
      case 'command-finished': {
        if (!settings['notifications.commandFinished']) return;
        const failed = notice.exitCode !== null && notice.exitCode !== 0;
        const workspace = workspaceOf(notice.sessionId);
        const duration = formatDuration(notice.durationMs, t);
        notifications.post({
          sessionId: notice.sessionId,
          title: failed
            ? t('agents.notify.commandFailedTitle', { code: notice.exitCode })
            : t('agents.notify.commandTitle'),
          ...(workspace ? { subtitle: workspace } : {}),
          body: notice.command
            ? t('agents.notify.commandBody', { command: notice.command, duration })
            : t('agents.notify.commandBodyNoName', { duration }),
        });
        return;
      }
    }
  };

  const updateBadge = (): void => {
    const count = options.settings()['agents.dockBadge'] ? service.waitingCount() : 0;
    app.dock?.setBadge(count > 0 ? String(count) : '');
  };

  const service: AgentService = new AgentService({
    settings: () => agentSettingsFrom(options.settings()),
    foregroundGroupNames: (info: SessionInfo) => foregroundGroupNames(info.pid),
    // Local terminals only: an SSH terminal's agent runs on the remote host.
    agentProcessState: (info: SessionInfo, agentNames) =>
      info.file.endsWith('/ssh') ? Promise.resolve(null) : agentProcessState(info.pid, agentNames),
    onViews: (views) => {
      updateBadge();
      const window = options.window();
      if (window && !window.isDestroyed())
        emitEvent(window.webContents, 'agents', 'changed', views);
    },
    onNotice,
    isWatched,
    logWarning: (message, error) => {
      options.logger.warn(message, error);
    },
  });

  const markSeen = (): void => {
    if (focusedSession && windowFocused) service.seen(focusedSession);
  };

  const ipc: ServiceImpl<Services['agents']> = {
    views: () => service.currentViews(),
    focus: (sessionId) => {
      focusedSession = sessionId;
      markSeen();
    },
    testNotification: () => {
      notifications.showNow({
        sessionId: null,
        title: t('agents.notify.testTitle'),
        body: t('agents.notify.testBody'),
      });
      return null;
    },
    openSystemSettings: async () => {
      await shell.openExternal(SYSTEM_NOTIFICATION_SETTINGS);
      return null;
    },
  };

  /** Session events in, never throwing: agent awareness must not take the session plumbing down. */
  const guard =
    <A extends unknown[]>(name: string, fn: (...args: A) => void) =>
    (...args: A): void => {
      try {
        fn(...args);
      } catch (error) {
        options.logger.error(`agent awareness: ${name} failed`, error);
      }
    };
  const events = {
    info: guard('info', (info: SessionInfo) => {
      service.info(info);
    }),
    exit: guard('exit', (id: string) => {
      service.exit(id);
    }),
    activity: guard('activity', (id: string) => {
      service.activity(id);
    }),
    bell: guard('bell', (id: string) => {
      service.bell(id);
    }),
    signal: guard('signal', (id: string, signal: Parameters<AgentService['signal']>[1]) => {
      service.signal(id, signal);
    }),
    input: guard('input', (id: string) => {
      service.input(id);
    }),
    forget: guard('forget', (id: string) => {
      service.forget(id);
    }),
  };

  return {
    service,
    events,
    ipc,
    /** The window gained or lost focus. */
    setWindowFocused(focused: boolean): void {
      windowFocused = focused;
      markSeen();
    },
    /** Settings changed: apply agent options and refresh the badge. */
    settingsChanged(previous: Settings, next: Settings): void {
      const keys = ['agents.enabled', 'agents.processNames', 'agents.waitingAfterSeconds'] as const;
      if (keys.some((key) => JSON.stringify(previous[key]) !== JSON.stringify(next[key])))
        service.reconfigure();
      if (previous['agents.dockBadge'] !== next['agents.dockBadge']) updateBadge();
    },
    dispose(): void {
      service.dispose();
    },
  };
}

export type AgentRuntime = ReturnType<typeof createAgentRuntime>;
