import { copyFileSync, existsSync, readFileSync, renameSync } from 'node:fs';
import { basename } from 'node:path';
import { errorInfo } from '@shared/errors';
import type { Notice } from '@shared/ipc/services/app';
import {
  defaultAppState,
  loadStateDocument,
  sanitizeAppState,
  type AppState,
  type StateRepair,
  type UiState,
  type WindowState,
  type ClassifySession,
} from '@shared/state/schema';
import type { Logger } from '../../log';
import { asidePath } from '../persistence/atomicFile';
import { DebouncedWriter } from '../persistence/debouncedWriter';
import { SerialFileWriter } from '../persistence/serialFileWriter';

export interface StateStoreOptions {
  readonly file: string;
  readonly logger: Logger;
  readonly notify: (notice: Omit<Notice, 'id'>) => void;
  readonly debounceMs?: number;
  /** What a session of a version-1 recovered workspace was (see ClassifySession). */
  readonly classifyRecovered?: ClassifySession;
}

/** Repairs are listed in the log, at most this many per occasion. */
const LOGGED_REPAIRS = 20;

/**
 * state.json owner. The renderer owns the UI part (workspaces, tabs, layouts, sidebars, zoom) and
 * sends it whole; main owns the window geometry. Writes are debounced and atomic; the quit path
 * flushes synchronously. Unreadable or newer-version files are moved aside, never overwritten;
 * individual bad values are repaired (the original file is kept as a copy) instead of discarding
 * the whole layout. Nothing is dropped silently: every repair or rejection is logged and shown.
 */
export class StateStore {
  private state: AppState = defaultAppState();
  /** Kinds of save-time repairs the user has already been told about (once per run each). */
  private readonly reported = new Set<string>();
  private readonly file: SerialFileWriter;
  private readonly writer: DebouncedWriter;

  constructor(private readonly options: StateStoreOptions) {
    this.file = new SerialFileWriter(options.file);
    this.writer = new DebouncedWriter({
      delayMs: options.debounceMs ?? 400,
      // The content is produced when the write starts, so a queued write saves the latest state.
      write: async () => {
        await this.file.write(() => this.serialize());
      },
      writeSync: () => {
        this.file.writeSync(this.serialize());
      },
      onError: (error) => {
        options.logger.error('saving state.json failed', error);
        options.notify({
          level: 'error',
          key: 'notices.saveFailed',
          params: { file: basename(options.file) },
          error: errorInfo(error),
        });
      },
    });
  }

  get current(): AppState {
    return this.state;
  }

  load(): AppState {
    const { file, logger, notify } = this.options;
    if (!existsSync(file)) return this.state;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      this.moveAside('corrupt', error instanceof Error ? error.message : String(error));
      return this.state;
    }
    const result = loadStateDocument(raw, this.options.classifyRecovered);
    switch (result.kind) {
      case 'ok':
        this.state = result.state;
        if (result.repairs.length > 0) this.keepRepairedOriginal(result.repairs);
        if (result.migrated || result.repairs.length > 0) this.writer.schedule();
        return this.state;
      case 'newer': {
        const aside = asidePath(file, `v${result.version}`);
        try {
          renameSync(file, aside);
          notify({
            level: 'warning',
            key: 'notices.stateNewer',
            params: { file: basename(aside) },
          });
        } catch (error) {
          logger.error('could not move newer state.json aside', error);
        }
        return this.state;
      }
      case 'invalid':
        this.moveAside('corrupt', result.reason);
        return this.state;
    }
  }

  /** The file as it was stays next to it, so a repair never loses anything for good. */
  private keepRepairedOriginal(repairs: readonly StateRepair[]): void {
    const { file, logger, notify } = this.options;
    const aside = asidePath(file, 'repaired');
    try {
      copyFileSync(file, aside);
    } catch (error) {
      logger.error('could not keep a copy of the repaired state.json', error);
    }
    logger.warn('state.json had invalid values; repaired', {
      aside,
      repairs: repairs.slice(0, LOGGED_REPAIRS),
    });
    notify({ level: 'warning', key: 'notices.stateRepaired', params: { file: basename(aside) } });
  }

  private moveAside(label: string, reason: string): void {
    const { file, logger, notify } = this.options;
    const aside = asidePath(file, label);
    try {
      renameSync(file, aside);
      logger.warn('state.json unreadable, moved aside', { aside, reason });
      notify({ level: 'warning', key: 'notices.stateCorrupt', params: { file: basename(aside) } });
    } catch (error) {
      logger.error('could not move corrupt state.json aside', error);
    }
  }

  /**
   * Validates renderer-provided UI state. Out-of-range values are repaired (and reported once per
   * kind); input that is not a state at all is rejected with a notice and never saved.
   */
  saveUi(value: unknown): boolean {
    const { logger, notify } = this.options;
    const isObject = typeof value === 'object' && value !== null && !Array.isArray(value);
    const sanitized = isObject
      ? sanitizeAppState({ ...value, version: this.state.version, window: this.state.window })
      : null;
    // Replacing the whole workspace list is not a repair: it would wipe the saved layout.
    if (!sanitized || sanitized.repairs.some((r) => r.path === 'workspaces' && r.fix === 'reset')) {
      logger.error('rejected UI state from the renderer that is not a state document');
      this.reportOnce('rejected', () => {
        notify({ level: 'error', key: 'notices.stateRejected' });
      });
      return false;
    }
    if (sanitized.repairs.length > 0) {
      logger.warn('UI state from the renderer had invalid values; repaired before saving', {
        repairs: sanitized.repairs.slice(0, LOGGED_REPAIRS),
      });
      const kinds = sanitized.repairs.map((r) => `${r.fix}:${r.path.replace(/\[\d+\]/g, '[]')}`);
      this.reportOnce([...new Set(kinds)].sort().join(','), () => {
        notify({ level: 'warning', key: 'notices.stateAdjusted' });
      });
    }
    const ui: UiState = sanitized.state;
    this.state = { ...this.state, ...ui, version: this.state.version, window: this.state.window };
    this.writer.schedule();
    return true;
  }

  private reportOnce(kind: string, report: () => void): void {
    if (this.reported.has(kind)) return;
    this.reported.add(kind);
    report();
  }

  saveWindow(window: WindowState): void {
    this.state = { ...this.state, window };
    this.writer.schedule();
  }

  flushSync(): void {
    this.writer.flushSync();
  }

  flush(): Promise<void> {
    return this.writer.flush();
  }

  private serialize(): string {
    return `${JSON.stringify(this.state, null, 2)}\n`;
  }
}
