/**
 * The document model: one TextDocument per file (per host), shared by every item showing it.
 * Each item has its own EditorSession (selection, undo history, scroll); edits in one session
 * are forwarded to the others, so two panes on one file stay in sync.
 *
 * Disk synchronisation follows @shared/documents/sync: watcher events (or a window-focus check
 * on hosts without watching) re-read the file and the state machine decides between a silent
 * reload, a conflict banner and the deleted state. Unsaved buffers are backed up (hot exit).
 */
import { ChangeSet, Text } from '@codemirror/state';
import type { LanguageSupport } from '@codemirror/language';
import type { TextFormat } from '@shared/documents/encoding';
import { detectIndentation, type Indentation } from '@shared/documents/indent';
import {
  keepMine,
  minimalChange,
  observeDisk,
  type DiskObservation,
  type DiskState,
} from '@shared/documents/sync';
import type { DiskStamp, ReadResult } from '@shared/ipc/services/documents';
import { bridge, call, IpcCallError } from '../../../ipc';
import { useSettings } from '../../../store/settings';
import { newId } from '../../../store/workspace';
import { onFileEvent } from '../../../workbench/fileEvents';
import { openItem } from '../../../workbench/open';
import { basename } from '../../../workbench/paths';
import { logWarning, reportError } from '../../../workbench/report';
import {
  documentKey,
  hostFacts,
  removeMeta,
  setMeta,
  takeBackup,
  useDocuments,
  type DocumentMeta,
} from '../store';
import { languageFor } from './setup';
import { userMessage } from '../../../workbench/errors';

export interface DocumentClient {
  readonly itemId: string;
  /** Changes made elsewhere (another session, a reload) to apply without adding to history. */
  applyRemote(changes: ChangeSet): void;
  /** Read-only flag, language or indentation changed. */
  refresh(): void;
}

const BACKUP_DELAY_MS = 750;

function textOf(value: string): Text {
  return Text.of(value.split('\n'));
}

export class TextDocument {
  text: Text;
  private baseText: Text;
  /** Disk content the buffer was last in sync with. */
  base: string;
  format: TextFormat;
  stamp: DiskStamp | null;
  disk: DiskState = 'in-sync';
  readOnly: boolean;
  readOnlyReason: 'lossy' | 'large' | undefined;
  indentation: Indentation | null;
  readonly languageName: string | null;
  language: LanguageSupport | null = null;
  readonly clients = new Set<DocumentClient>();
  private readonly listeners = new Set<() => void>();
  private backupTimer: number | null = null;
  private saving: Promise<boolean> | null = null;
  private checkPending = false;
  private disposed = false;

  constructor(
    public key: string,
    readonly workspaceId: string,
    public path: string,
    readonly hostId: string,
    init: {
      readonly text: string;
      readonly base: string;
      readonly format: TextFormat;
      readonly stamp: DiskStamp | null;
      readonly readOnlyReason?: 'lossy' | 'large';
    },
  ) {
    this.text = textOf(init.text);
    this.base = init.base;
    this.baseText = init.base === init.text ? this.text : textOf(init.base);
    this.format = init.format;
    this.stamp = init.stamp;
    this.readOnlyReason = init.readOnlyReason;
    this.readOnly = init.readOnlyReason !== undefined;
    this.indentation = useSettings.getState().values['editor.detectIndentation']
      ? detectIndentation(init.text)
      : null;
    const language = languageFor(basename(path));
    this.languageName = language.name;
    void language.load.then((support) => {
      if (this.disposed || !support) return;
      this.language = support;
      for (const client of this.clients) client.refresh();
    });
  }

  get name(): string {
    return basename(this.path);
  }

  get dirty(): boolean {
    return this.text.length !== this.baseText.length || !this.text.eq(this.baseText);
  }

  /** Text change listeners (live markdown preview, compare view). */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private publish(patch: Partial<DocumentMeta> = {}): void {
    setMeta(this.key, {
      workspaceId: this.workspaceId,
      path: this.path,
      status: 'ready',
      dirty: this.dirty,
      disk: this.disk,
      readOnly: this.readOnly,
      ...(this.readOnlyReason ? { readOnlyReason: this.readOnlyReason } : {}),
      format: this.format,
      ...patch,
    });
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
    this.publish();
    this.scheduleBackup();
  }

  /** A session edited the text: forward to every other session. */
  localChange(source: DocumentClient, changes: ChangeSet): void {
    this.text = changes.apply(this.text);
    for (const client of this.clients) if (client !== source) client.applyRemote(changes);
    this.changed();
  }

  /** Replaces the whole buffer (reload / revert), as a minimal change so cursors survive. */
  replaceText(value: string): void {
    const change = minimalChange(this.text.toString(), value);
    if (!change) return;
    const changes = ChangeSet.of(change, this.text.length);
    this.text = changes.apply(this.text);
    for (const client of this.clients) client.applyRemote(changes);
    this.changed();
  }

  private setBase(value: string, stamp: DiskStamp | null): void {
    this.base = value;
    this.baseText = textOf(value);
    if (stamp) this.stamp = stamp;
  }

  // --- disk ---------------------------------------------------------------------------------

  /** True when a check result must be dropped (disposed, or a save started meanwhile). */
  private superseded(): boolean {
    if (this.saving) {
      this.checkPending = true;
      return true;
    }
    return this.disposed;
  }

  /** Re-reads the file and reacts (watcher event, window focus, after a save). */
  async check(): Promise<void> {
    if (this.disposed) return;
    if (this.saving) {
      this.checkPending = true;
      return;
    }
    let result: ReadResult;
    try {
      result = await call(
        bridge.documents.read(this.workspaceId, this.path, {
          allowLarge: this.readOnlyReason === 'large',
        }),
      );
    } catch (error) {
      reportError('editor.readFailed', { name: this.name, message: userMessage(error) }, error);
      return;
    }
    if (this.superseded()) return;
    const observation: DiskObservation =
      result.kind === 'text'
        ? { kind: 'text', text: result.text }
        : result.kind === 'missing'
          ? { kind: 'deleted' }
          : { kind: 'unreadable' };
    const { disk, reaction } = observeDisk(
      { base: this.base, buffer: this.text.toString(), disk: this.disk },
      observation,
    );
    this.disk = disk;
    const stamp = result.kind === 'text' ? { mtimeMs: result.mtimeMs, size: result.size } : null;
    switch (reaction.kind) {
      case 'reload':
        this.setBase(reaction.text, stamp);
        this.replaceText(reaction.text);
        this.deleteBackup();
        break;
      case 'adopt':
        this.setBase(reaction.text, stamp);
        this.deleteBackup();
        break;
      case 'none':
        if (stamp && disk === 'in-sync') this.stamp = stamp;
        break;
    }
    this.publish();
  }

  /** Banner "Reload": take the disk version, dropping the buffer's changes. */
  async reloadFromDisk(): Promise<void> {
    const result = await call(
      bridge.documents.read(this.workspaceId, this.path, {
        allowLarge: this.readOnlyReason === 'large',
      }),
    );
    if (result.kind !== 'text') {
      await this.check();
      return;
    }
    this.setBase(result.text, { mtimeMs: result.mtimeMs, size: result.size });
    this.disk = 'in-sync';
    this.replaceText(result.text);
    this.deleteBackup();
    this.publish({ restored: false });
  }

  /** Banner "Keep mine": the disk version becomes the base; the buffer stays dirty. */
  async keepMine(): Promise<void> {
    const result = await call(
      bridge.documents.read(this.workspaceId, this.path, {
        allowLarge: this.readOnlyReason === 'large',
      }),
    );
    if (result.kind === 'text') {
      const next = keepMine(result.text);
      this.setBase(next.base, { mtimeMs: result.mtimeMs, size: result.size });
      this.disk = next.disk;
    }
    this.publish();
    this.scheduleBackup();
  }

  /** The current disk text (compare view); null when the file is not readable text. */
  async diskText(): Promise<string | null> {
    const result = await call(
      bridge.documents.read(this.workspaceId, this.path, {
        allowLarge: this.readOnlyReason === 'large',
      }),
    );
    return result.kind === 'text' ? result.text : null;
  }

  /**
   * Saves the buffer. Asks first when the file changed on disk meanwhile; "Compare" opens the
   * buffer-vs-disk diff instead. Resolves whether the document is saved afterwards.
   */
  save(onCompare: () => void): Promise<boolean> {
    if (this.saving) return this.saving;
    if (this.readOnly) return Promise.resolve(false);
    this.saving = this.performSave(onCompare).finally(() => {
      this.saving = null;
      if (this.checkPending) {
        this.checkPending = false;
        void this.check();
      }
    });
    return this.saving;
  }

  private async performSave(onCompare: () => void): Promise<boolean> {
    try {
      if (this.disk === 'conflict' || (await this.changedOnDisk())) {
        const choice = await call(bridge.documents.askOverwrite(this.name));
        if (choice === 'compare') {
          onCompare();
          return false;
        }
        if (choice === 'cancel') return false;
      }
      const text = this.text.toString();
      const stamp = await call(
        bridge.documents.write(this.workspaceId, this.path, text, this.format),
      );
      this.setBase(text, stamp);
      this.disk = 'in-sync';
      if (this.dirty) this.scheduleBackup();
      else this.deleteBackup();
      this.publish({ restored: false });
      return !this.dirty;
    } catch (error) {
      // The buffer keeps the text either way; a read-only file was left untouched on purpose.
      if (error instanceof IpcCallError && error.code === 'read-only')
        reportError('editor.saveReadOnly', { name: this.name }, error);
      else
        reportError('editor.saveFailed', { name: this.name, message: userMessage(error) }, error);
      return false;
    }
  }

  /**
   * Compares the disk with the base right before saving, on every host: change events are not
   * enough (remote hosts have none, and one may still be on its way or was never sent). A file
   * that is gone is created again; one that is no longer text counts as changed.
   */
  private async changedOnDisk(): Promise<boolean> {
    const result = await call(
      bridge.documents.read(this.workspaceId, this.path, { allowLarge: true }),
    );
    if (result.kind === 'missing') return false;
    return (
      result.kind !== 'text' || (result.text !== this.base && result.text !== this.text.toString())
    );
  }

  /** "Don't Save" / "Revert": back to the disk version. */
  async revert(): Promise<void> {
    await this.reloadFromDisk();
  }

  // --- hot exit -----------------------------------------------------------------------------

  private scheduleBackup(): void {
    if (this.backupTimer !== null) window.clearTimeout(this.backupTimer);
    this.backupTimer = window.setTimeout(() => {
      this.backupTimer = null;
      this.writeBackup();
    }, BACKUP_DELAY_MS);
  }

  /** Writes the backup now if one is pending (window unload). */
  flushBackup(): void {
    if (this.backupTimer === null) return;
    window.clearTimeout(this.backupTimer);
    this.backupTimer = null;
    this.writeBackup();
  }

  private writeBackup(): void {
    if (this.disposed) return;
    if (!this.dirty) {
      this.deleteBackup();
      return;
    }
    bridge.documents.saveBackup({
      key: this.key,
      workspaceId: this.workspaceId,
      path: this.path,
      text: this.text.toString(),
      format: this.format,
      base: this.base,
      savedAt: Date.now(),
    });
  }

  private deleteBackup(): void {
    if (this.backupTimer !== null) {
      window.clearTimeout(this.backupTimer);
      this.backupTimer = null;
    }
    bridge.documents.deleteBackup(this.key);
  }

  /** Follows a rename/move made by the app (explorer). */
  rename(key: string, path: string): void {
    const dirty = this.dirty;
    this.deleteBackup();
    removeMeta(this.key);
    this.key = key;
    this.path = path;
    this.publish();
    if (dirty) this.scheduleBackup();
  }

  dispose(discard: boolean): void {
    if (this.disposed) return;
    if (discard) this.deleteBackup();
    else this.flushBackup();
    this.disposed = true;
    this.listeners.clear();
    removeMeta(this.key);
  }
}

// ---------------------------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------------------------

const documents = new Map<string, TextDocument>();
/** Keys whose file is not (yet) text: binary, missing, large… (watched so they can recover). */
const placeholders = new Map<string, { workspaceId: string; path: string }>();
const loading = new Map<string, Promise<TextDocument | null>>();
const largeAllowed = new Set<string>();

export function getDocument(key: string): TextDocument | undefined {
  return documents.get(key);
}

export function loadedDocuments(): TextDocument[] {
  return [...documents.values()];
}

async function load(
  key: string,
  workspaceId: string,
  path: string,
  hostId: string,
): Promise<TextDocument | null> {
  setMeta(key, { workspaceId, path, status: 'loading' });
  let result: ReadResult;
  try {
    result = await call(
      bridge.documents.read(workspaceId, path, { allowLarge: largeAllowed.has(key) }),
    );
  } catch (error) {
    placeholders.set(key, { workspaceId, path });
    setMeta(key, { workspaceId, path, status: 'error', message: userMessage(error) });
    return null;
  }
  const backup = takeBackup(key);
  if (result.kind !== 'text') {
    if (result.kind === 'missing' && backup) {
      // The file is gone but unsaved changes survive: keep them, marked deleted.
      const document = new TextDocument(key, workspaceId, path, hostId, {
        text: backup.text,
        base: backup.base,
        format: backup.format,
        stamp: null,
      });
      document.disk = 'deleted';
      documents.set(key, document);
      setMeta(key, {
        workspaceId,
        path,
        status: 'ready',
        dirty: true,
        disk: 'deleted',
        restored: true,
        format: backup.format,
      });
      return document;
    }
    placeholders.set(key, { workspaceId, path });
    setMeta(key, {
      workspaceId,
      path,
      status: result.kind,
      dirty: false,
      restored: false,
      ...('size' in result ? { size: result.size } : {}),
    });
    return null;
  }
  placeholders.delete(key);
  const format: TextFormat = { encoding: result.encoding, bom: result.bom, eol: result.eol };
  const readOnlyReason = result.lossy ? 'lossy' : largeAllowed.has(key) ? 'large' : undefined;
  const stamp = { mtimeMs: result.mtimeMs, size: result.size };
  const document = new TextDocument(key, workspaceId, path, hostId, {
    text: backup && !readOnlyReason ? backup.text : result.text,
    base: backup && !readOnlyReason ? backup.base : result.text,
    format: backup?.format ?? format,
    stamp,
    ...(readOnlyReason ? { readOnlyReason } : {}),
  });
  documents.set(key, document);
  if (backup && !readOnlyReason) {
    const { disk } = observeDisk(
      { base: backup.base, buffer: backup.text, disk: 'in-sync' },
      { kind: 'text', text: result.text },
    );
    document.disk = disk;
    setMeta(key, {
      workspaceId,
      path,
      status: 'ready',
      dirty: document.dirty,
      disk,
      restored: true,
      format: document.format,
      readOnly: false,
    });
  } else {
    setMeta(key, {
      workspaceId,
      path,
      status: 'ready',
      dirty: false,
      disk: 'in-sync',
      restored: false,
      format,
      readOnly: readOnlyReason !== undefined,
      ...(readOnlyReason ? { readOnlyReason } : {}),
    });
  }
  return document;
}

/** Loads (or returns) the document of a file; null when the file is not editable text. */
export async function openDocument(
  workspaceId: string,
  path: string,
): Promise<TextDocument | null> {
  const facts = await hostFacts(workspaceId);
  const key = documentKey(facts.hostId, path);
  const existing = documents.get(key);
  if (existing) return existing;
  let pending = loading.get(key);
  if (!pending) {
    pending = load(key, workspaceId, path, facts.hostId).finally(() => {
      loading.delete(key);
      scheduleWatchSync();
    });
    loading.set(key, pending);
  }
  return pending;
}

/** Re-reads a document that is not loaded as text (retry, "Open Read-Only", file re-created). */
export async function reopenDocument(
  workspaceId: string,
  path: string,
  options: { allowLarge?: boolean } = {},
): Promise<TextDocument | null> {
  const facts = await hostFacts(workspaceId);
  const key = documentKey(facts.hostId, path);
  if (options.allowLarge) largeAllowed.add(key);
  if (documents.has(key)) return documents.get(key) ?? null;
  placeholders.delete(key);
  return openDocument(workspaceId, path);
}

/** Disposes documents no item references any more (`keys`: still referenced). */
export function releaseUnreferenced(referenced: ReadonlySet<string>): void {
  for (const [key, document] of documents) {
    if (referenced.has(key)) continue;
    document.dispose(true);
    documents.delete(key);
  }
  for (const key of placeholders.keys()) {
    if (!referenced.has(key)) {
      placeholders.delete(key);
      removeMeta(key);
    }
  }
  scheduleWatchSync();
}

// --- watching -------------------------------------------------------------------------------

/** Files watched without being documents (image / PDF previews, diffs). */
const fileWatchers = new Map<
  string,
  { readonly workspaceId: string; readonly path: string; readonly listeners: Set<() => void> }
>();

/** Calls `listener` whenever the file changes on disk; returns the unsubscribe function. */
export function watchFile(workspaceId: string, path: string, listener: () => void): () => void {
  let active = true;
  let key: string | null = null;
  void hostFacts(workspaceId).then((facts) => {
    if (!active) return;
    key = documentKey(facts.hostId, path);
    const entry = fileWatchers.get(key) ?? { workspaceId, path, listeners: new Set<() => void>() };
    entry.listeners.add(listener);
    fileWatchers.set(key, entry);
    scheduleWatchSync();
  });
  return () => {
    active = false;
    if (key === null) return;
    const entry = fileWatchers.get(key);
    entry?.listeners.delete(listener);
    if (entry && entry.listeners.size === 0) {
      fileWatchers.delete(key);
      scheduleWatchSync();
    }
  };
}

let watchTimer: number | null = null;
/** Documents whose file is watched already (newly watched ones are re-checked once). */
let watched = new Set<TextDocument>();

function scheduleWatchSync(): void {
  if (watchTimer !== null) return;
  watchTimer = window.setTimeout(() => {
    watchTimer = null;
    const current = [...documents.values()];
    const entries = [
      ...current.map((d) => ({ workspaceId: d.workspaceId, path: d.path })),
      ...placeholders.values(),
      ...[...fileWatchers.values()].map(({ workspaceId, path }) => ({ workspaceId, path })),
    ];
    const added = current.filter((document) => !watched.has(document));
    watched = new Set(current);
    call(bridge.documents.watch(entries))
      .then(() => {
        // A change between reading the file and the watcher starting would go unnoticed.
        for (const document of added) void document.check();
      })
      .catch((error: unknown) => {
        logWarning('updating document watchers failed', error);
      });
  }, 30);
}

function onDiskChanged(hostId: string, path: string): void {
  const key = documentKey(hostId, path);
  for (const listener of [...(fileWatchers.get(key)?.listeners ?? [])]) listener();
  const document = documents.get(key);
  if (document) {
    void document.check();
    return;
  }
  const placeholder = placeholders.get(key);
  if (placeholder) {
    placeholders.delete(key);
    void openDocument(placeholder.workspaceId, placeholder.path);
  }
}

/** Hosts without change events: re-check open documents when the window regains focus. */
function onWindowFocus(): void {
  const { hosts } = useDocuments.getState();
  for (const document of documents.values()) {
    if (hosts[document.workspaceId]?.watch === false) void document.check();
  }
}

bridge.documents.on('changed', onDiskChanged);
window.addEventListener('focus', onWindowFocus);
window.addEventListener('beforeunload', () => {
  for (const document of documents.values()) document.flushBackup();
});

/**
 * A document follows its file to `path`. When another document is open there (the move replaced
 * that file), no unsaved text may be lost and no backup overwritten: a clean one gives way; a
 * dirty one keeps its place and re-checks the disk (its file was replaced: conflict), and the
 * moved document — if it is clean it is dropped, if it is dirty too it stays at its old path
 * (now missing on disk, so it shows as deleted with Save) in an editor of its own.
 */
function follow(document: TextDocument, key: string, nextKey: string, path: string): void {
  const occupant = documents.get(nextKey);
  placeholders.delete(nextKey);
  if (occupant && occupant !== document) {
    if (!occupant.dirty) {
      documents.delete(nextKey);
      occupant.dispose(true);
    } else {
      void occupant.check();
      if (!document.dirty) {
        documents.delete(key);
        document.dispose(true);
      } else {
        void document.check();
        // After every listener of this event: the items that showed it have moved on by then.
        queueMicrotask(() => {
          openItem({ id: newId(), type: 'editor', props: { path: document.path, preview: false } });
        });
      }
      return;
    }
  }
  documents.delete(key);
  documents.set(nextKey, document);
  document.rename(nextKey, path);
}

onFileEvent((event) => {
  const { hostIds } = useDocuments.getState();
  const hostId = hostIds[event.workspaceId];
  if (hostId === undefined) return;
  if (event.kind === 'moved') {
    const prefix = event.from.endsWith('/') ? event.from : `${event.from}/`;
    const moved = (path: string): string | null =>
      path === event.from
        ? event.to
        : path.startsWith(prefix)
          ? `${event.to}/${path.slice(prefix.length)}`
          : null;
    for (const [key, document] of [...documents]) {
      if (document.hostId !== hostId) continue;
      const path = moved(document.path);
      if (path !== null) follow(document, key, documentKey(hostId, path), path);
    }
    // Files that are not text yet: the items showing them now open the new path afresh.
    for (const [key, placeholder] of [...placeholders]) {
      if (hostIds[placeholder.workspaceId] !== hostId || moved(placeholder.path) === null) continue;
      placeholders.delete(key);
      removeMeta(key);
    }
    scheduleWatchSync();
  } else {
    // Deleted, or back again (Undo of Move to Trash): open documents re-read the disk.
    for (const document of documents.values()) {
      if (
        document.hostId === hostId &&
        (document.path === event.path || document.path.startsWith(`${event.path}/`))
      )
        void document.check();
    }
  }
});
