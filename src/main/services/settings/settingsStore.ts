import { jsonErrorLocation } from '@shared/settings/jsonError';
import { existsSync, readFileSync, renameSync, watch, type FSWatcher } from 'node:fs';
import { basename, dirname } from 'node:path';
import type { Notice } from '@shared/ipc/services/app';
import type { JsonObject } from '@shared/persistence/migrate';
import { parse, formatIssues } from '@shared/schema';
import {
  SETTINGS_VERSION,
  defaultSettings,
  isSettingKey,
  loadSettingsDocument,
  settingDefinitions,
  type SettingKey,
  type Settings,
} from '@shared/settings';
import type { SettingDefinition } from '@shared/settings/define';
import type { Logger } from '../../log';
import { asidePath } from '../persistence/atomicFile';
import { SerialFileWriter } from '../persistence/serialFileWriter';

export interface SettingsSnapshotInternal {
  readonly values: Settings;
  readonly invalidKeys: readonly SettingKey[];
}

type Listener = (snapshot: SettingsSnapshotInternal) => void;

interface ChangeSpec {
  readonly apply: (doc: JsonObject) => JsonObject;
  /** `skip`: nothing to do when the file does not exist (resetting a key). */
  readonly whenMissing: 'create' | 'skip';
}

interface PendingChange extends ChangeSpec {
  readonly resolve: () => void;
  readonly reject: (error: Error) => void;
}

const emptyDoc = (): JsonObject => ({ version: SETTINGS_VERSION });
const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));
const serialize = (doc: JsonObject): string => `${JSON.stringify(doc, null, 2)}\n`;

export interface SettingsStoreOptions {
  readonly file: string;
  readonly logger: Logger;
  readonly notify: (notice: Omit<Notice, 'id'>) => void;
  /** Debounce for file-system change events (editors write in several steps). */
  readonly watchDebounceMs?: number;
}

/**
 * settings.json owner. The file is human-editable: only explicitly set keys are stored, unknown
 * keys are preserved, and external edits are picked up live through a directory watcher.
 *
 * Failure policy: an unreadable file at startup is moved aside (`*.corrupt-<ts>`) and defaults
 * are used with a notice. An unreadable file during a live reload (the user is mid-edit) keeps
 * the last valid settings and shows a notice instead — moving the file away under an open editor
 * would be hostile.
 */
export class SettingsStore {
  private doc: JsonObject = emptyDoc();
  private snapshot: SettingsSnapshotInternal = { values: defaultSettings(), invalidKeys: [] };
  private readonly listeners = new Set<Listener>();
  private watchers: FSWatcher[] = [];
  private reloadTimer: NodeJS.Timeout | null = null;
  /**
   * The text the current settings came from (our own write or an external edit): a watcher event
   * for exactly this text changes nothing. Any other text — also going back to an older one, as
   * an undo in the editor does — is applied.
   */
  private lastApplied: string | null = null;
  private lastInvalidKeys = '';
  private readonly file: SerialFileWriter;
  /** Changes not yet committed, in the order they were made. */
  private readonly pending: PendingChange[] = [];

  constructor(private readonly options: SettingsStoreOptions) {
    this.file = new SerialFileWriter(options.file, 0o644);
  }

  get current(): SettingsSnapshotInternal {
    return this.snapshot;
  }

  get values(): Settings {
    return this.snapshot.values;
  }

  onChange(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Initial load. Never throws. */
  load(): void {
    const { file } = this.options;
    if (!existsSync(file)) {
      this.apply(emptyDoc(), false);
      return;
    }
    const text = this.readText();
    if (text === null) return;
    const parsed = this.parseText(text);
    if (parsed.ok) {
      this.lastApplied = text;
      this.apply(parsed.value, false);
      return;
    }
    const aside = asidePath(file, 'corrupt');
    try {
      renameSync(file, aside);
      this.options.logger.warn('settings.json unreadable, moved aside', {
        aside,
        reason: parsed.reason,
      });
      this.options.notify({
        level: 'warning',
        key: 'notices.settingsCorrupt',
        params: { file: basename(aside) },
      });
    } catch (error) {
      this.options.logger.error('could not move corrupt settings.json aside', error);
    }
    this.apply(emptyDoc(), false);
  }

  /**
   * Starts watching the settings file's directory (robust against atomic-rename saves) and, for a
   * symlinked settings.json, the directory of the file it points to.
   */
  watch(): void {
    if (this.watchers.length > 0) return;
    const { file, watchDebounceMs = 120 } = this.options;
    const targets = [file, this.file.target()].filter(
      (path, index, all) => all.indexOf(path) === index,
    );
    for (const target of targets) {
      try {
        const watcher = watch(dirname(target), { persistent: false }, (_event, name) => {
          if (name !== null && name !== basename(target)) return;
          if (this.reloadTimer) clearTimeout(this.reloadTimer);
          this.reloadTimer = setTimeout(() => {
            this.reloadTimer = null;
            this.reload();
          }, watchDebounceMs);
        });
        watcher.on('error', (error) => {
          this.options.logger.error('settings watcher failed', error);
        });
        this.watchers.push(watcher);
      } catch (error) {
        this.options.logger.error('could not watch settings.json', error);
      }
    }
  }

  dispose(): void {
    for (const watcher of this.watchers.splice(0)) watcher.close();
    if (this.reloadTimer) clearTimeout(this.reloadTimer);
  }

  /** Validates and writes one key, preserving every other key in the file. */
  async set(key: string, value: unknown): Promise<void> {
    if (!isSettingKey(key)) throw new Error(`unknown setting "${key}"`);
    const definition: SettingDefinition<unknown> = settingDefinitions[key];
    const result = parse(definition.schema, value);
    if (!result.ok) throw new Error(`invalid value for "${key}": ${formatIssues(result.issues)}`);
    await this.change({ apply: (doc) => ({ ...doc, [key]: result.value }), whenMissing: 'create' });
  }

  /** Removes one key from the file, so the default applies again (other keys untouched). */
  async reset(key: string): Promise<void> {
    if (!isSettingKey(key)) throw new Error(`unknown setting "${key}"`);
    await this.change({
      apply: ({ [key]: _removed, ...rest }) => rest,
      whenMissing: 'skip',
    });
  }

  /**
   * Quit path: commits every change that is still queued or in flight, synchronously. Writes
   * that are still in flight are superseded and never land after this.
   */
  flushSync(): void {
    const changes = this.pending.splice(0);
    if (changes.length === 0) return;
    try {
      const base = this.readDocForWrite();
      if (base === null && changes.every((change) => change.whenMissing === 'skip')) {
        for (const change of changes) change.resolve();
        return;
      }
      const doc = changes.reduce((current, change) => change.apply(current), base ?? emptyDoc());
      const text = serialize(doc);
      this.file.writeSync(text);
      this.lastApplied = text;
      this.apply(doc, false);
      for (const change of changes) change.resolve();
    } catch (error) {
      this.options.logger.error('could not save settings.json at quit', error);
      for (const change of changes) change.reject(asError(error));
    }
  }

  /**
   * Queues one change. All writers of settings.json go through one serialised writer, and every
   * change is applied to the file as it is on disk when its write starts, so concurrent changes
   * and manual edits made meanwhile are kept.
   */
  private change(spec: ChangeSpec): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      const change: PendingChange = { ...spec, resolve, reject };
      this.pending.push(change);
      let base: string | null = null;
      let doc: JsonObject = emptyDoc();
      let text = '';
      this.file
        .write(
          () => {
            // Already committed by flushSync.
            if (!this.pending.includes(change)) return null;
            base = this.readRaw();
            const current = this.readDocForWrite(base);
            if (current === null && change.whenMissing === 'skip') return null;
            doc = change.apply(current ?? emptyDoc());
            text = serialize(doc);
            return text;
          },
          // A manual edit that landed after we read the file: apply the change to that instead.
          { isCurrent: () => this.readRaw() === base },
        )
        .then(
          (committed) => {
            if (!this.forget(change)) return;
            if (committed) {
              this.lastApplied = text;
              this.apply(doc, true);
            }
            resolve();
          },
          (error: unknown) => {
            if (this.forget(change)) reject(asError(error));
          },
        );
    });
  }

  /** Removes a change from the pending list; false when flushSync already settled it. */
  private forget(change: PendingChange): boolean {
    const index = this.pending.indexOf(change);
    if (index < 0) return false;
    this.pending.splice(index, 1);
    return true;
  }

  /** The file content, or null when it does not exist. */
  private readRaw(): string | null {
    try {
      return readFileSync(this.options.file, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw new Error(`settings.json is not readable: ${String(error)}`, { cause: error });
    }
  }

  /** The parsed file (null when missing); throws when it cannot be merged into safely. */
  private readDocForWrite(text: string | null = this.readRaw()): JsonObject | null {
    if (text === null) return null;
    const parsed = this.parseText(text);
    if (!parsed.ok) throw new Error(`settings.json contains an error: ${parsed.reason}`);
    return parsed.value;
  }

  private reload(): void {
    if (!existsSync(this.options.file)) {
      this.lastApplied = null;
      this.apply(emptyDoc(), true);
      return;
    }
    const text = this.readText();
    if (text === null || text === this.lastApplied) return;
    const parsed = this.parseText(text);
    if (!parsed.ok) {
      // The user sees where the problem is; the parser's own (English) wording goes to the log.
      this.options.logger.warn('settings.json not applied', { reason: parsed.reason });
      this.options.notify(
        parsed.at
          ? { level: 'warning', key: 'notices.settingsInvalidJson', params: parsed.at }
          : { level: 'warning', key: 'notices.settingsInvalidDocument' },
      );
      return;
    }
    this.lastApplied = text;
    this.apply(parsed.value, true);
  }

  private readText(): string | null {
    try {
      return readFileSync(this.options.file, 'utf8');
    } catch (error) {
      this.options.logger.error('could not read settings.json', error);
      return null;
    }
  }

  private parseText(
    text: string,
  ):
    | { ok: true; value: JsonObject }
    | { ok: false; reason: string; at: { line: number; column: number } | null } {
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return { ok: false, reason, at: jsonErrorLocation(text) };
    }
    const loaded = loadSettingsDocument(raw);
    if (loaded.kind === 'invalid') return { ok: false, reason: loaded.reason, at: null };
    return { ok: true, value: loaded.doc };
  }

  private apply(doc: JsonObject, emit: boolean): void {
    const loaded = loadSettingsDocument(doc);
    if (loaded.kind === 'invalid') return;
    if (loaded.kind === 'newer' && this.doc.version !== doc.version) {
      this.options.notify({ level: 'info', key: 'notices.settingsNewer' });
    }
    this.doc = loaded.doc;
    const { values, invalidKeys } = loaded.resolved;
    const invalidSignature = invalidKeys.join(',');
    if (invalidKeys.length > 0 && invalidSignature !== this.lastInvalidKeys) {
      this.options.notify({
        level: 'warning',
        key: 'notices.settingsInvalidKeys',
        params: { keys: invalidKeys.join(', ') },
      });
    }
    this.lastInvalidKeys = invalidSignature;
    this.snapshot = { values, invalidKeys };
    if (emit) for (const listener of this.listeners) listener(this.snapshot);
  }
}
