/**
 * The notification backend over Electron's `Notification` (injected, so it is testable without
 * Electron). A notification must stay referenced while it can still be clicked, or its click
 * handler may be garbage collected; macOS does not reliably emit `close` when a notification
 * leaves Notification Center, so references are released on click/close/failure *and* bounded:
 * only the most recent {@link MAX_LIVE_NOTIFICATIONS} are kept (older ones can still be clicked
 * in Notification Center, they just bring the app forward without revealing a pane).
 */
import type { Logger } from '../../log';
import type { NotificationBackend, NotificationContent } from './notificationCenter';

export const MAX_LIVE_NOTIFICATIONS = 50;

/** The part of Electron's `Notification` this backend uses. */
export interface NativeNotification {
  on(event: 'click' | 'close', listener: () => void): unknown;
  on(event: 'failed', listener: (event: unknown, error: string) => void): unknown;
  show(): void;
}

export interface NativeBackendOptions {
  readonly isSupported: () => boolean;
  readonly create: (content: NotificationContent) => NativeNotification;
  readonly logger: Logger;
  readonly limit?: number;
}

export function nativeNotificationBackend(
  options: NativeBackendOptions,
): NotificationBackend & { liveCount(): number } {
  const limit = options.limit ?? MAX_LIVE_NOTIFICATIONS;
  // Insertion order = age; the first entry is the oldest.
  const live = new Set<NativeNotification>();
  return {
    liveCount: () => live.size,
    show(content, onClick) {
      if (!options.isSupported()) return;
      const notification = options.create(content);
      live.add(notification);
      for (const oldest of live) {
        if (live.size <= limit) break;
        live.delete(oldest);
      }
      const release = (): void => {
        live.delete(notification);
      };
      notification.on('click', () => {
        release();
        onClick();
      });
      notification.on('close', release);
      notification.on('failed', (_event, error) => {
        release();
        options.logger.warn('notification failed', { error });
      });
      notification.show();
    },
  };
}
