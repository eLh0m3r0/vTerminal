/**
 * macOS notifications with coalescing: notifications posted within a short window are merged
 * into one ("3 sessions need your attention"); clicking it reveals the first session. The first
 * notification ever shown makes macOS ask for permission once; a denial is respected silently by
 * the OS, and Settings › Agents & notifications explains how to change it.
 */

export interface NotificationContent {
  readonly title: string;
  readonly subtitle?: string;
  readonly body: string;
  readonly silent: boolean;
}

export interface NotificationBackend {
  show(content: NotificationContent, onClick: () => void): void;
}

export interface NotificationRequest {
  /** The session to reveal when the notification is clicked (null: just bring the app forward). */
  readonly sessionId: string | null;
  readonly title: string;
  readonly subtitle?: string;
  readonly body: string;
}

export interface NotificationCenterOptions {
  readonly backend: NotificationBackend;
  readonly enabled: () => boolean;
  readonly sound: () => boolean;
  /** Title and body of the merged notification for `count` requests. */
  readonly summary: (count: number, first: NotificationRequest) => { title: string; body: string };
  readonly onClick: (sessionId: string | null) => void;
  readonly coalesceMs?: number;
  readonly setTimer?: (fn: () => void, ms: number) => unknown;
}

export class NotificationCenter {
  private queue: NotificationRequest[] = [];
  private flushPending = false;

  constructor(private readonly options: NotificationCenterOptions) {}

  post(request: NotificationRequest): void {
    if (!this.options.enabled()) return;
    this.queue.push(request);
    if (this.flushPending) return;
    this.flushPending = true;
    const setTimer = this.options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
    setTimer(() => {
      this.flushPending = false;
      this.flush();
    }, this.options.coalesceMs ?? 1200);
  }

  /** Shows a notification right away, outside coalescing (the settings "test" button). */
  showNow(request: NotificationRequest): void {
    this.show(request);
  }

  private flush(): void {
    const requests = this.queue;
    this.queue = [];
    const first = requests[0];
    if (!first || !this.options.enabled()) return;
    // Several transitions of one session collapse into its latest state.
    const latest = new Map<string | null, NotificationRequest>();
    for (const request of requests) latest.set(request.sessionId, request);
    const distinct = [...latest.values()];
    if (distinct.length === 1) {
      this.show(distinct[0] ?? first);
      return;
    }
    const summary = this.options.summary(distinct.length, first);
    this.show({ sessionId: first.sessionId, ...summary });
  }

  private show(request: NotificationRequest): void {
    this.options.backend.show(
      {
        title: request.title,
        ...(request.subtitle ? { subtitle: request.subtitle } : {}),
        body: request.body,
        silent: !this.options.sound(),
      },
      () => {
        this.options.onClick(request.sessionId);
      },
    );
  }
}
