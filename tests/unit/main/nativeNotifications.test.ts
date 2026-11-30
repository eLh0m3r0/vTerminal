/**
 * Review finding #35: references to shown notifications must not grow without bound when macOS
 * never reports `close`.
 */
import { describe, expect, it } from 'vitest';
import {
  MAX_LIVE_NOTIFICATIONS,
  nativeNotificationBackend,
  type NativeNotification,
} from '../../../src/main/services/notifications/nativeBackend';

class FakeNotification implements NativeNotification {
  private readonly listeners = new Map<string, (...args: never[]) => void>();
  shown = false;
  on(event: string, listener: (...args: never[]) => void): this {
    this.listeners.set(event, listener);
    return this;
  }
  show(): void {
    this.shown = true;
  }
  emit(event: string, ...args: unknown[]): void {
    (this.listeners.get(event) as ((...values: unknown[]) => void) | undefined)?.(...args);
  }
}

const logger = { info: () => undefined, warn: () => undefined, error: () => undefined };
const content = { title: 't', body: 'b', silent: true };

describe('native notification backend', () => {
  it('keeps at most the most recent notifications referenced when none ever closes', () => {
    const created: FakeNotification[] = [];
    const backend = nativeNotificationBackend({
      isSupported: () => true,
      create: () => {
        const notification = new FakeNotification();
        created.push(notification);
        return notification;
      },
      logger,
    });
    for (let i = 0; i < 1000; i++) backend.show(content, () => undefined);
    expect(created).toHaveLength(1000);
    expect(created.every((n) => n.shown)).toBe(true);
    expect(backend.liveCount()).toBe(MAX_LIVE_NOTIFICATIONS);
  });

  it('releases on click, close and failure, and still runs the click handler', () => {
    const created: FakeNotification[] = [];
    let clicks = 0;
    const backend = nativeNotificationBackend({
      isSupported: () => true,
      create: () => {
        const notification = new FakeNotification();
        created.push(notification);
        return notification;
      },
      logger,
    });
    for (let i = 0; i < 3; i++) backend.show(content, () => (clicks += 1));
    expect(backend.liveCount()).toBe(3);
    created[0]?.emit('click');
    created[1]?.emit('close');
    created[2]?.emit('failed', {}, 'denied');
    expect(backend.liveCount()).toBe(0);
    expect(clicks).toBe(1);
  });

  it('shows nothing where notifications are unsupported', () => {
    let made = 0;
    const backend = nativeNotificationBackend({
      isSupported: () => false,
      create: () => {
        made += 1;
        return new FakeNotification();
      },
      logger,
    });
    backend.show(content, () => undefined);
    expect(made).toBe(0);
    expect(backend.liveCount()).toBe(0);
  });
});
