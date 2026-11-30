/**
 * Lightweight document state for the parts of the UI that are always loaded: item titles (dirty
 * dot), close confirmations, the status bar and banners. The documents themselves (CodeMirror
 * text, sessions) live in the lazily loaded model (./model); this store only mirrors facts.
 *
 * A document is identified by `<hostId>:<path>`, so two workspaces on the same machine share one
 * document per file. Host ids come from main (`documents.host`) and are cached per workspace.
 */
import { create } from 'zustand';
import type { TextFormat } from '@shared/documents/encoding';
import type { DiskState } from '@shared/documents/sync';
import type { DocumentBackup, HostFacts } from '@shared/ipc/services/documents';
import { bridge, call } from '../../ipc';

export type DocumentStatus =
  'loading' | 'ready' | 'binary' | 'large' | 'too-large' | 'missing' | 'directory' | 'error';

export interface DocumentMeta {
  readonly key: string;
  readonly workspaceId: string;
  readonly path: string;
  readonly status: DocumentStatus;
  readonly dirty: boolean;
  readonly disk: DiskState;
  readonly readOnly: boolean;
  /** Why the document is read-only (banner). */
  readonly readOnlyReason?: 'lossy' | 'large';
  readonly format?: TextFormat;
  readonly size?: number;
  readonly message?: string;
  /** Unsaved changes came from a hot-exit backup (one-time banner). */
  readonly restored: boolean;
}

export interface EditorStatusInfo {
  readonly line: number;
  readonly column: number;
  readonly cursors: number;
  readonly selected: number;
  readonly language: string | null;
  readonly format: TextFormat | null;
  readonly indent: { readonly useTabs: boolean; readonly size: number };
  readonly readOnly: boolean;
}

interface DocumentsState {
  readonly docs: Readonly<Record<string, DocumentMeta>>;
  /** Host facts per workspace id (from main). */
  readonly hosts: Readonly<Record<string, HostFacts>>;
  /** Host id per workspace id: from `hosts`, or from hot-exit backups before main answered. */
  readonly hostIds: Readonly<Record<string, string>>;
  /** Cursor/format facts per editor item id, for the status bar. */
  readonly status: Readonly<Record<string, EditorStatusInfo>>;
  /** Hot-exit backups not yet applied to a loaded document, by document key. */
  readonly backups: Readonly<Record<string, DocumentBackup>>;
}

export const useDocuments = create<DocumentsState>(() => ({
  docs: {},
  hosts: {},
  hostIds: {},
  status: {},
  backups: {},
}));

export function documentKey(hostId: string, path: string): string {
  return `${hostId}:${path}`;
}

const pendingHosts = new Map<string, Promise<HostFacts>>();

/** Host facts of a workspace (cached; one IPC round trip per workspace). */
export function hostFacts(workspaceId: string): Promise<HostFacts> {
  const known = useDocuments.getState().hosts[workspaceId];
  if (known) return Promise.resolve(known);
  let pending = pendingHosts.get(workspaceId);
  if (!pending) {
    pending = call(bridge.documents.host(workspaceId)).then((facts) => {
      useDocuments.setState((state) => ({
        hosts: { ...state.hosts, [workspaceId]: facts },
        hostIds: { ...state.hostIds, [workspaceId]: facts.hostId },
      }));
      return facts;
    });
    pending.finally(() => pendingHosts.delete(workspaceId)).catch(() => undefined);
    pendingHosts.set(workspaceId, pending);
  }
  return pending;
}

export function keyFor(
  workspaceId: string,
  path: string,
  state = useDocuments.getState(),
): string | null {
  const hostId = state.hostIds[workspaceId];
  return hostId !== undefined ? documentKey(hostId, path) : null;
}

/** The document shown by an item of a workspace, if it is known. */
export function useDocumentMeta(workspaceId: string, path: string): DocumentMeta | undefined {
  return useDocuments((state) => {
    const key = keyFor(workspaceId, path, state);
    return key ? state.docs[key] : undefined;
  });
}

export function metaFor(workspaceId: string, path: string): DocumentMeta | undefined {
  const key = keyFor(workspaceId, path);
  return key ? useDocuments.getState().docs[key] : undefined;
}

export function setMeta(
  key: string,
  patch: Partial<DocumentMeta> & Pick<DocumentMeta, 'workspaceId' | 'path'>,
): void {
  useDocuments.setState((state) => {
    const previous = state.docs[key];
    const next: DocumentMeta = {
      key,
      status: 'loading',
      dirty: false,
      disk: 'in-sync',
      readOnly: false,
      restored: false,
      ...previous,
      ...patch,
    };
    return { docs: { ...state.docs, [key]: next } };
  });
}

export function removeMeta(key: string): void {
  useDocuments.setState((state) => {
    const { [key]: _removed, ...docs } = state.docs;
    return { docs };
  });
}

export function setEditorStatus(itemId: string, info: EditorStatusInfo | null): void {
  useDocuments.setState((state) => {
    if (info === null) {
      const { [itemId]: _removed, ...status } = state.status;
      return { status };
    }
    return { status: { ...state.status, [itemId]: info } };
  });
}

export function useEditorStatus(itemId: string | null): EditorStatusInfo | undefined {
  return useDocuments((state) => (itemId ? state.status[itemId] : undefined));
}

/** Records backups found at startup: their documents show as dirty before they are loaded. */
export function registerBackups(backups: readonly DocumentBackup[]): void {
  useDocuments.setState((state) => {
    const hostIds = { ...state.hostIds };
    const docs = { ...state.docs };
    const pending = { ...state.backups };
    for (const backup of backups) {
      const hostId = backup.key.slice(0, backup.key.length - backup.path.length - 1);
      hostIds[backup.workspaceId] ??= hostId;
      pending[backup.key] = backup;
      docs[backup.key] = {
        key: backup.key,
        workspaceId: backup.workspaceId,
        path: backup.path,
        status: 'loading',
        dirty: true,
        disk: 'in-sync',
        readOnly: false,
        restored: true,
      };
    }
    return { hostIds, docs, backups: pending };
  });
}

export function takeBackup(key: string): DocumentBackup | undefined {
  const backup = useDocuments.getState().backups[key];
  if (backup) {
    useDocuments.setState((state) => {
      const { [key]: _taken, ...backups } = state.backups;
      return { backups };
    });
  }
  return backup;
}
