import { randomUUID } from 'node:crypto';
import type { Notice } from '@shared/ipc/services/app';

/**
 * User-visible notices raised in main (corrupt files, invalid settings, …). Queued until the
 * renderer has taken the startup batch, then delivered live.
 */
export class NoticeCenter {
  private queue: Notice[] = [];
  private live: ((notice: Notice) => void) | null = null;

  push(notice: Omit<Notice, 'id'>): void {
    const full: Notice = { ...notice, id: randomUUID() };
    if (this.live) this.live(full);
    else this.queue.push(full);
  }

  /** Returns queued notices and switches to live delivery. */
  take(deliver: (notice: Notice) => void): Notice[] {
    const queued = this.queue;
    this.queue = [];
    this.live = deliver;
    return queued;
  }

  /** Back to queueing (renderer reloading). */
  pause(): void {
    this.live = null;
  }
}
