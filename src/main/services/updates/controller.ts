/**
 * Automatic updates (SPEC §9a): what to check when, the state Settings shows, and what the user
 * is told. The updater itself (electron-updater + Squirrel.Mac, ./electronUpdater.ts) is behind
 * {@link UpdateBackend}, so this logic runs in unit tests without Electron.
 *
 * - Checks run STARTUP_DELAY_MS after start, then every CHECK_INTERVAL_MS, and after the Mac wakes
 *   when the last check is older than that — only while `updates.automatic` is on. "Check for
 *   Updates…" always works (it is the user asking).
 * - A newer version downloads in the background; once Squirrel.Mac has verified and staged it
 *   (signature against this app's designated requirement), the user gets one sticky notice per
 *   version with "Restart to Update"; ignored, it installs when vTerminal quits.
 * - Background failures (offline, GitHub down) are only logged and shown in Settings; a check by
 *   hand reports every outcome.
 */
import type { Notice } from '@shared/ipc/services/app';
import type { UpdateState, UpdateStatus } from '@shared/ipc/services/updates';
import type { Logger } from '../../log';

export const STARTUP_DELAY_MS = 15_000;
export const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

export interface BackendEvents {
  /** A newer version was found; its download starts. */
  readonly downloading: (version: string) => void;
  readonly progress: (percent: number) => void;
  /** Downloaded and staged by Squirrel.Mac: installs on quit. */
  readonly ready: (version: string) => void;
  /** An error outside a running `check()` (e.g. Squirrel.Mac rejecting the download). */
  readonly error: (error: unknown) => void;
}

export interface UpdateBackend {
  /**
   * Looks for a newer version. Resolves with null when there is none, else with its version
   * once the download has started (`ready` follows when it is staged).
   */
  check(): Promise<string | null>;
  /** Quits, installs the staged update and starts the new version. */
  quitAndInstall(): void;
}

export interface UpdateControllerOptions {
  readonly version: string;
  /** Null when this build can update itself, else why not. */
  readonly unavailable: 'development' | 'unsigned' | null;
  readonly automatic: () => boolean;
  readonly loadBackend: (events: BackendEvents) => Promise<UpdateBackend>;
  readonly changed: (status: UpdateStatus) => void;
  readonly notify: (notice: Omit<Notice, 'id'>) => void;
  /**
   * Prepares the quit for the update (keeps sessions running, saves state). Resolves false when
   * the user decided against it (file transfers are running): the update waits for the next quit.
   */
  readonly beforeRestart: () => Promise<boolean>;
  readonly logger: Logger;
  readonly now?: () => number;
  readonly setTimer?: (run: () => void, ms: number) => unknown;
  readonly clearTimer?: (timer: unknown) => void;
}

export class UpdateController {
  private state: UpdateState;
  private lastCheck: number | null = null;
  private backend: Promise<UpdateBackend> | null = null;
  private running: Promise<void> | null = null;
  private timer: unknown = null;
  private started = false;
  /** A check by hand is waiting for its outcome. */
  private manualPending = false;
  /** Versions whose "ready" notice was shown (once per version, unless asked again). */
  private readonly announced = new Set<string>();
  private readonly now: () => number;
  private readonly setTimer: (run: () => void, ms: number) => unknown;
  private readonly clearTimer: (timer: unknown) => void;

  constructor(private readonly options: UpdateControllerOptions) {
    this.state = options.unavailable
      ? { kind: 'unavailable', reason: options.unavailable }
      : { kind: 'idle' };
    this.now = options.now ?? Date.now;
    this.setTimer =
      options.setTimer ??
      ((run, ms) => {
        const timer = setTimeout(run, ms);
        timer.unref();
        return timer;
      });
    this.clearTimer =
      options.clearTimer ?? ((timer) => clearTimeout(timer as ReturnType<typeof setTimeout>));
  }

  get status(): UpdateStatus {
    return { state: this.state, version: this.options.version, lastCheck: this.lastCheck };
  }

  /** Starts the automatic checks (if this build can update and the setting is on). */
  start(): void {
    this.started = true;
    this.schedule(STARTUP_DELAY_MS);
  }

  /** `updates.automatic` changed. */
  settingChanged(): void {
    if (!this.started) return;
    if (this.options.automatic()) this.schedule(this.dueIn());
    else this.cancelTimer();
  }

  /** The Mac woke up: check if the last check is too old. */
  resumed(): void {
    if (this.started && this.options.automatic() && this.dueIn() === 0) this.schedule(0);
  }

  stop(): void {
    this.started = false;
    this.cancelTimer();
  }

  /** "Check for Updates…": checks now and reports the outcome, whatever the setting says. */
  checkNow(): UpdateStatus {
    const state = this.state;
    switch (state.kind) {
      case 'unavailable':
        this.options.notify({
          level: 'info',
          key:
            state.reason === 'development' ? 'notices.updateDevelopment' : 'notices.updateUnsigned',
        });
        return this.status;
      case 'ready':
        this.announceReady(state.version);
        return this.status;
      case 'checking':
      case 'downloading':
        // Joins the check under way; its outcome is reported when it ends.
        this.manualPending = true;
        if (state.kind === 'downloading') this.notifyDownloading(state.version);
        return this.status;
      case 'idle':
      case 'upToDate':
      case 'failed':
        break;
    }
    this.manualPending = true;
    void this.check();
    return this.status;
  }

  /** "Restart to Update": only once an update is staged; otherwise a check by hand. */
  async restart(): Promise<void> {
    if (this.state.kind !== 'ready') {
      this.checkNow();
      return;
    }
    const backend = await this.loadBackend();
    const { version } = this.state;
    if (!(await this.options.beforeRestart())) return;
    this.options.logger.info('restarting to install the update', { version });
    backend.quitAndInstall();
  }

  private dueIn(): number {
    if (this.lastCheck === null) return 0;
    return Math.max(0, this.lastCheck + CHECK_INTERVAL_MS - this.now());
  }

  private cancelTimer(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
  }

  private schedule(ms: number): void {
    this.cancelTimer();
    if (this.state.kind === 'unavailable' || !this.options.automatic()) return;
    this.timer = this.setTimer(() => {
      this.timer = null;
      void this.check().finally(() => {
        if (this.started) this.schedule(CHECK_INTERVAL_MS);
      });
    }, ms);
  }

  private set(state: UpdateState): void {
    this.state = state;
    this.options.changed(this.status);
  }

  private loadBackend(): Promise<UpdateBackend> {
    this.backend ??= this.options
      .loadBackend({
        downloading: (version) => {
          this.onDownloading(version);
        },
        progress: (percent) => {
          if (this.state.kind === 'downloading')
            this.set({ ...this.state, percent: Math.max(0, Math.min(100, percent)) });
        },
        ready: (version) => {
          this.onReady(version);
        },
        error: (error) => {
          this.onError(error);
        },
      })
      .catch((error: unknown) => {
        this.backend = null;
        throw error;
      });
    return this.backend;
  }

  /** One check at a time; a staged update is never checked over. */
  private check(): Promise<void> {
    if (this.running) return this.running;
    if (this.state.kind === 'ready' || this.state.kind === 'unavailable') return Promise.resolve();
    this.running = this.runCheck().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async runCheck(): Promise<void> {
    this.set({ kind: 'checking' });
    try {
      const backend = await this.loadBackend();
      const version = await backend.check();
      this.lastCheck = this.now();
      if (version === null) {
        this.options.logger.info('no update available', { version: this.options.version });
        this.set({ kind: 'upToDate' });
        if (this.takeManual())
          this.options.notify({
            level: 'info',
            key: 'notices.updateNone',
            params: { version: this.options.version },
          });
        return;
      }
      // `downloading` (or already `ready`) was set by the backend's events.
      this.onDownloading(version);
    } catch (error) {
      this.lastCheck = this.now();
      this.onError(error);
    }
  }

  private takeManual(): boolean {
    const manual = this.manualPending;
    this.manualPending = false;
    return manual;
  }

  private notifyDownloading(version: string): void {
    this.options.notify({ level: 'info', key: 'notices.updateDownloading', params: { version } });
  }

  private onDownloading(version: string): void {
    if (this.state.kind === 'ready') return;
    if (this.state.kind !== 'downloading' || this.state.version !== version) {
      this.options.logger.info('downloading update', { version });
      this.set({ kind: 'downloading', version, percent: null });
      // The user who asked hears that it is coming; the ready notice follows either way.
      if (this.manualPending) this.notifyDownloading(version);
    }
  }

  private onReady(version: string): void {
    this.options.logger.info('update ready', { version });
    this.manualPending = false;
    this.set({ kind: 'ready', version });
    if (!this.announced.has(version)) this.announceReady(version);
  }

  private announceReady(version: string): void {
    this.announced.add(version);
    this.options.notify({
      level: 'info',
      key: 'notices.updateReady',
      params: { version },
      sticky: true,
      action: { key: 'notices.updateRestart', command: 'app.restartToUpdate' },
    });
  }

  private onError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.options.logger.warn('update failed', { error: message.slice(0, 2000) });
    if (this.state.kind === 'ready') return;
    this.set({ kind: 'failed', message: message.slice(0, 500) });
    if (this.takeManual())
      this.options.notify({
        level: 'warning',
        key: 'notices.updateFailed',
        error: { message: message.slice(0, 2000) },
      });
  }
}
